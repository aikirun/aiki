import { asNonEmptyArray, isNonEmptyArray, shuffleArray } from "@aikirun/lib/collection/array";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import { and, eq, inArray, isNull, lt, lte, sql } from "drizzle-orm";

import { keysetStreamCursorFilter } from "./lib/keyset-stream";
import { valuesTable } from "./lib/values-table";
import { computeMaxRank, PRIORITY_LEVELS } from "../../../../lib/rank";
import type {
	WorkflowRunOutboxRepository,
	WorkflowRunOutboxRowClaimed,
	WorkflowRunOutboxRowPending,
	WorkflowRunOutboxRowPublished,
} from "../../types/workflow-run-outbox";
import type { SqliteDb } from "../provider";
import { workflowRunOutbox } from "../schema";

export const createWorkflowRunOutboxRepository = (db: SqliteDb): WorkflowRunOutboxRepository => ({
	async createBatch(_context, rows) {
		await db.insert(workflowRunOutbox).values(rows);
	},

	async deleteByWorkflowRunIds(workflowRunIds) {
		await db.delete(workflowRunOutbox).where(inArray(workflowRunOutbox.workflowRunId, workflowRunIds));
	},

	async deleteStaleClaimed(_context, ids, claimIdleTimeoutMs) {
		const rows = await db
			.delete(workflowRunOutbox)
			.where(
				and(
					inArray(workflowRunOutbox.id, ids),
					eq(workflowRunOutbox.status, "claimed"),
					lt(workflowRunOutbox.claimedAt, (Date.now() - claimIdleTimeoutMs) as TimestampMs)
				)
			)
			.returning({ workflowRunId: workflowRunOutbox.workflowRunId });

		return rows.map((row) => row.workflowRunId);
	},

	async listPending(_context, limit) {
		const rows = await db
			.select()
			.from(workflowRunOutbox)
			.where(eq(workflowRunOutbox.status, "pending"))
			.orderBy(workflowRunOutbox.nextPublishAttemptRank, workflowRunOutbox.id)
			.limit(limit);

		return rows as WorkflowRunOutboxRowPending[];
	},

	async leaseDuePending(_context, params) {
		const { leaseDurationMs, limit } = params;
		const now = Date.now();
		const maxNextPublishAttemptRank = computeMaxRank({ dueBy: now });

		const leaseRankBase = (now + leaseDurationMs) * PRIORITY_LEVELS;

		const duePendingRows = db
			.select({ id: workflowRunOutbox.id })
			.from(workflowRunOutbox)
			.where(
				and(
					eq(workflowRunOutbox.status, "pending"),
					lte(workflowRunOutbox.nextPublishAttemptRank, maxNextPublishAttemptRank)
				)
			)
			.orderBy(workflowRunOutbox.nextPublishAttemptRank, workflowRunOutbox.id)
			.limit(limit);

		const rows = await db
			.update(workflowRunOutbox)
			.set({
				// Each row preserves its priority digit, only the dueAt portion of the rank shifts.
				nextPublishAttemptRank: sql`${leaseRankBase} + (${workflowRunOutbox.rank} - floor(${workflowRunOutbox.rank} / ${PRIORITY_LEVELS}) * ${PRIORITY_LEVELS})`,
			})
			.where(
				and(
					eq(workflowRunOutbox.status, "pending"),
					lte(workflowRunOutbox.nextPublishAttemptRank, maxNextPublishAttemptRank),
					inArray(workflowRunOutbox.id, duePendingRows)
				)
			)
			.returning();

		return rows as WorkflowRunOutboxRowPending[];
	},

	async markPublished(_context, entries) {
		const now = Date.now() as TimestampMs;
		const valueRows = asNonEmptyArray(entries.map((entry) => sql`(${entry.id}, ${entry.nextPublishAttemptRank})`));

		await db
			.update(workflowRunOutbox)
			.set({
				status: "published",
				firstPublishedAt: sql`COALESCE(${workflowRunOutbox.firstPublishedAt}, ${now})`,
				lastPublishedAt: now,
				nextPublishAttemptRank: sql`v.next_publish_attempt_rank`,
			})
			.from(valuesTable("v", ["id", "next_publish_attempt_rank"], valueRows))
			.where(and(eq(workflowRunOutbox.status, "pending"), sql`${workflowRunOutbox.id} = v.id`));
	},

	async setNextPublishAttemptRank(_context, entries) {
		const valueRows = asNonEmptyArray(entries.map((entry) => sql`(${entry.id}, ${entry.nextPublishAttemptRank})`));

		await db
			.update(workflowRunOutbox)
			.set({ nextPublishAttemptRank: sql`v.next_publish_attempt_rank` })
			.from(valuesTable("v", ["id", "next_publish_attempt_rank"], valueRows))
			.where(and(eq(workflowRunOutbox.status, "pending"), sql`${workflowRunOutbox.id} = v.id`));
	},

	// firstPublishedAt and lastPublishedAt are not cleared so that backoff anchors survive recovery churn.
	// nextPublishAttemptRank resets to rank so the returned row is immediately due.
	async returnPublishedToPending(_context, ids) {
		await db
			.update(workflowRunOutbox)
			.set({ status: "pending", claimedAt: null, nextPublishAttemptRank: workflowRunOutbox.rank })
			.where(and(inArray(workflowRunOutbox.id, ids), eq(workflowRunOutbox.status, "published")));
	},

	// firstPublishedAt and lastPublishedAt are not cleared so that backoff anchors survive recovery churn.
	// nextPublishAttemptRank resets to rank so the returned row is immediately due.
	async returnStaleClaimedToPending(_context, params) {
		const { ids, claimIdleTimeoutMs } = params;
		return db
			.update(workflowRunOutbox)
			.set({ status: "pending", claimedAt: null, nextPublishAttemptRank: workflowRunOutbox.rank })
			.where(
				and(
					inArray(workflowRunOutbox.id, ids),
					eq(workflowRunOutbox.status, "claimed"),
					lt(workflowRunOutbox.claimedAt, (Date.now() - claimIdleTimeoutMs) as TimestampMs)
				)
			)
			.returning({ workflowRunId: workflowRunOutbox.workflowRunId });
	},

	async markClaimed(namespaceId, workflowRunId) {
		await db
			.update(workflowRunOutbox)
			.set({ status: "claimed", claimedAt: Date.now() as TimestampMs })
			.where(and(eq(workflowRunOutbox.namespaceId, namespaceId), eq(workflowRunOutbox.workflowRunId, workflowRunId)));
	},

	async refreshClaim(namespaceId, workflowRunId) {
		await db
			.update(workflowRunOutbox)
			.set({ claimedAt: Date.now() as TimestampMs })
			.where(
				and(
					eq(workflowRunOutbox.namespaceId, namespaceId),
					eq(workflowRunOutbox.workflowRunId, workflowRunId),
					eq(workflowRunOutbox.status, "claimed")
				)
			);
	},

	async listDueForRepublish(_context, params) {
		const { limit, cursor } = params;
		const maxNextPublishAttemptRank = computeMaxRank({ dueBy: Date.now() });

		const rows = await db
			.select()
			.from(workflowRunOutbox)
			.where(
				and(
					eq(workflowRunOutbox.status, "published"),
					lte(workflowRunOutbox.nextPublishAttemptRank, maxNextPublishAttemptRank),
					keysetStreamCursorFilter(workflowRunOutbox.nextPublishAttemptRank, workflowRunOutbox.id, cursor)
				)
			)
			.orderBy(workflowRunOutbox.nextPublishAttemptRank, workflowRunOutbox.id)
			.limit(limit);

		return rows as WorkflowRunOutboxRowPublished[];
	},

	async listStaleClaimed(_context, params) {
		const { claimIdleTimeoutMs, limit, cursor } = params;
		const rows = await db
			.select()
			.from(workflowRunOutbox)
			.where(
				and(
					eq(workflowRunOutbox.status, "claimed"),
					lt(workflowRunOutbox.claimedAt, (Date.now() - claimIdleTimeoutMs) as TimestampMs),
					keysetStreamCursorFilter(workflowRunOutbox.claimedAt, workflowRunOutbox.id, cursor)
				)
			)
			.orderBy(workflowRunOutbox.claimedAt, workflowRunOutbox.id)
			.limit(limit);

		return rows as WorkflowRunOutboxRowClaimed[];
	},

	async listAgedOutUnclaimed(_context, params) {
		const { maxId, limit, cursorId } = params;
		const conditions = [inArray(workflowRunOutbox.status, ["pending", "published"]), lte(workflowRunOutbox.id, maxId)];
		if (cursorId !== undefined) {
			conditions.push(sql`${workflowRunOutbox.id} > ${cursorId}`);
		}

		return db
			.select({
				id: workflowRunOutbox.id,
				workflowRunId: workflowRunOutbox.workflowRunId,
			})
			.from(workflowRunOutbox)
			.where(and(...conditions))
			.orderBy(workflowRunOutbox.id)
			.limit(limit);
	},

	async getByWorkflowRunId(params) {
		const result = await db
			.select()
			.from(workflowRunOutbox)
			.where(
				and(
					eq(workflowRunOutbox.namespaceId, params.namespaceId),
					eq(workflowRunOutbox.workflowRunId, params.workflowRunId)
				)
			)
			.limit(1);

		return result[0] ?? null;
	},

	async deleteByWorkflowRunId(params) {
		await db
			.delete(workflowRunOutbox)
			.where(
				and(
					eq(workflowRunOutbox.namespaceId, params.namespaceId),
					eq(workflowRunOutbox.workflowRunId, params.workflowRunId)
				)
			);
	},

	/**
	 * Claims up to `limit` pending runs. A queue here is one workflow and pool.
	 *
	 * For example, a worker wants 3 runs, and two queues have pending runs, lowest rank first:
	 *
	 *   queue A: [a1, a2, a3]
	 *   queue B: [b1, b2]
	 *
	 * 1. Put the runs in one line: every queue's first run, then every queue's second, and so on.
	 *
	 *   [a1, b1, a2, b2, a3]
	 *
	 * 2. Take the first 3 and mark them as claimed.
	 *
	 *   [a1, b1, a2]
	 *
	 * Unlike Postgres, there is no need to skip runs that another worker is claiming. SQLite allows
	 * one write at a time, so the next claim builds its line after this one has finished.
	 */
	async claimPending(namespaceId, filters, limit) {
		const pools = isNonEmptyArray(filters.pools) ? filters.pools : [null];
		const queues = filters.workflows.flatMap((workflow) => pools.map((pool) => ({ workflow, pool })));

		// Shuffled, so that a worker with room for one run doesn't always claim from the same queue.
		const queueEntriesQueries = shuffleArray(queues).map(({ workflow, pool }, queueIndex) => {
			// One query per queue. A single query for all of them makes SQLite sort every pending
			// run, because the index is only in rank order within one workflow and pool.
			const lowestRankedEntries = db
				.select({ id: workflowRunOutbox.id, rank: workflowRunOutbox.rank })
				.from(workflowRunOutbox)
				.where(
					and(
						eq(workflowRunOutbox.namespaceId, namespaceId),
						eq(workflowRunOutbox.status, "pending"),
						eq(workflowRunOutbox.workflowSource, workflow.source),
						eq(workflowRunOutbox.workflowName, workflow.name),
						eq(workflowRunOutbox.workflowVersionId, workflow.versionId),
						pool === null ? isNull(workflowRunOutbox.pool) : eq(workflowRunOutbox.pool, pool)
					)
				)
				.orderBy(workflowRunOutbox.rank, workflowRunOutbox.id)
				.limit(limit);
			return sql`
				select id, row_number() over (order by rank, id) as turn, cast(${queueIndex} as integer) as queue_index
				from ${lowestRankedEntries} as lowest_ranked_entry
			`;
		});

		// Grouped by id, so that a queue requested twice doesn't use up the limit.
		const claimableEntryIds = db
			.select({ id: sql<string>`id` })
			.from(sql`(${sql.join(queueEntriesQueries, sql` union all `)}) as queue_entry`)
			.groupBy(sql`id`)
			.orderBy(sql`min(turn)`, sql`min(queue_index)`)
			.limit(limit);

		return db
			.update(workflowRunOutbox)
			.set({ status: "claimed", claimedAt: Date.now() as TimestampMs })
			.where(and(eq(workflowRunOutbox.status, "pending"), inArray(workflowRunOutbox.id, claimableEntryIds)))
			.returning({ workflowRunId: workflowRunOutbox.workflowRunId });
	},
});
