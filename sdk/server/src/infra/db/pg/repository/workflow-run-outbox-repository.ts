import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import { isNonEmptyArray, shuffleArray } from "@aikirun/lib/collection/array";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { WorkflowSource } from "@aikirun/types/workflow";
import type { WorkflowRunId } from "@aikirun/types/workflow/run";
import { and, eq, inArray, isNull, lt, lte, type SQL, sql } from "drizzle-orm";

import { keysetStreamCursorFilter } from "./lib/keyset-stream";
import type { KeysetStreamCursor } from "../../../../lib/keyset-stream";
import { computeMaxRank, PRIORITY_LEVELS } from "../../../../lib/rank";
import type { DaemonContext } from "../../../../middleware/context";
import type { PgDb } from "../provider";
import { workflowRunOutbox } from "../schema";

export type WorkflowRunOutboxRow = typeof workflowRunOutbox.$inferSelect;
export type WorkflowRunOutboxRowInsert = typeof workflowRunOutbox.$inferInsert;
export type WorkflowRunOutboxRowInsertPending = WorkflowRunOutboxRowInsert & { status: "pending" };
export type WorkflowRunOutboxRowPending = WorkflowRunOutboxRow & { status: "pending" };
export type WorkflowRunOutboxRowPublished = WorkflowRunOutboxRow & {
	status: "published";
	firstPublishedAt: TimestampMs;
	lastPublishedAt: TimestampMs;
};
export type WorkflowRunOutboxRowClaimed = WorkflowRunOutboxRow & { status: "claimed"; claimedAt: TimestampMs };

interface ClaimFilter {
	workflows: NonEmptyArray<{ source: WorkflowSource; name: string; versionId: string }>;
	pools?: string[];
}

// How many more runs a claim looks at than it needs, to make up for the ones it skips cos other workers claimed them.
const SPARE_CLAIM_CANDIDATES = 50;

export const createWorkflowRunOutboxRepository = (db: PgDb) => ({
	async createBatch(_context: DaemonContext, rows: NonEmptyArray<WorkflowRunOutboxRowInsert>): Promise<void> {
		await db.insert(workflowRunOutbox).values(rows);
	},

	async deleteByWorkflowRunIds(workflowRunIds: NonEmptyArray<string>): Promise<void> {
		await db.delete(workflowRunOutbox).where(inArray(workflowRunOutbox.workflowRunId, workflowRunIds));
	},

	async deleteStaleClaimed(
		_context: DaemonContext,
		ids: NonEmptyArray<string>,
		claimIdleTimeoutMs: number
	): Promise<string[]> {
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

	async listPending(_context: DaemonContext, limit: number): Promise<WorkflowRunOutboxRowPending[]> {
		const rows = await db
			.select()
			.from(workflowRunOutbox)
			.where(eq(workflowRunOutbox.status, "pending"))
			.orderBy(workflowRunOutbox.nextPublishAttemptRank, workflowRunOutbox.id)
			.limit(limit);

		return rows as WorkflowRunOutboxRowPending[];
	},

	async leaseDuePending(
		_context: DaemonContext,
		params: { leaseDurationMs: number; limit: number }
	): Promise<WorkflowRunOutboxRowPending[]> {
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

		const lockedEntries = lockPendingInIdOrder(
			db,
			and(
				lte(workflowRunOutbox.nextPublishAttemptRank, maxNextPublishAttemptRank),
				inArray(workflowRunOutbox.id, duePendingRows)
			)
		);

		const rows = await db
			.with(lockedEntries)
			.update(workflowRunOutbox)
			.set({
				// Each row preserves its priority digit, only the dueAt portion of the rank shifts.
				nextPublishAttemptRank: sql`${leaseRankBase} + (${workflowRunOutbox.rank} - floor(${workflowRunOutbox.rank} / ${PRIORITY_LEVELS}) * ${PRIORITY_LEVELS})`,
			})
			.where(
				and(
					eq(workflowRunOutbox.status, "pending"),
					lte(workflowRunOutbox.nextPublishAttemptRank, maxNextPublishAttemptRank),
					inArray(workflowRunOutbox.id, db.select({ id: lockedEntries.id }).from(lockedEntries))
				)
			)
			.returning();

		return rows as WorkflowRunOutboxRowPending[];
	},

	async markPublished(
		_context: DaemonContext,
		entries: NonEmptyArray<{ id: string; nextPublishAttemptRank: number }>
	): Promise<void> {
		const now = Date.now() as TimestampMs;

		const lockedEntries = lockPendingInIdOrder(
			db,
			inArray(
				workflowRunOutbox.id,
				entries.map((entry) => entry.id)
			)
		);
		const valueRows = entries.map((entry, index) => {
			if (index === 0) {
				return sql`(${entry.id}::text, ${entry.nextPublishAttemptRank}::float8)`;
			}
			return sql`(${entry.id}, ${entry.nextPublishAttemptRank})`;
		});

		await db
			.with(lockedEntries)
			.update(workflowRunOutbox)
			.set({
				status: "published",
				firstPublishedAt: sql`COALESCE(${workflowRunOutbox.firstPublishedAt}, ${new Date(now).toISOString()}::timestamptz)`,
				lastPublishedAt: now,
				nextPublishAttemptRank: sql`v.next_publish_attempt_rank`,
			})
			.from(sql`(VALUES ${sql.join(valueRows, sql`, `)}) AS v(id, next_publish_attempt_rank)`)
			.where(
				and(
					eq(workflowRunOutbox.status, "pending"),
					sql`${workflowRunOutbox.id} = v.id`,
					inArray(workflowRunOutbox.id, db.select({ id: lockedEntries.id }).from(lockedEntries))
				)
			);
	},

	async setNextPublishAttemptRank(
		_context: DaemonContext,
		entries: NonEmptyArray<{ id: string; nextPublishAttemptRank: number }>
	): Promise<void> {
		const lockedEntries = lockPendingInIdOrder(
			db,
			inArray(
				workflowRunOutbox.id,
				entries.map((entry) => entry.id)
			)
		);
		const valueRows = entries.map((entry, index) => {
			if (index === 0) {
				return sql`(${entry.id}::text, ${entry.nextPublishAttemptRank}::float8)`;
			}
			return sql`(${entry.id}, ${entry.nextPublishAttemptRank})`;
		});

		await db
			.with(lockedEntries)
			.update(workflowRunOutbox)
			.set({ nextPublishAttemptRank: sql`v.next_publish_attempt_rank` })
			.from(sql`(VALUES ${sql.join(valueRows, sql`, `)}) AS v(id, next_publish_attempt_rank)`)
			.where(
				and(
					eq(workflowRunOutbox.status, "pending"),
					sql`${workflowRunOutbox.id} = v.id`,
					inArray(workflowRunOutbox.id, db.select({ id: lockedEntries.id }).from(lockedEntries))
				)
			);
	},

	// firstPublishedAt and lastPublishedAt are not cleared so that backoff anchors survive recovery churn.
	// nextPublishAttemptRank resets to rank so the returned row is immediately due.
	async returnPublishedToPending(_context: DaemonContext, ids: NonEmptyArray<string>): Promise<void> {
		await db
			.update(workflowRunOutbox)
			.set({ status: "pending", claimedAt: null, nextPublishAttemptRank: workflowRunOutbox.rank })
			.where(and(inArray(workflowRunOutbox.id, ids), eq(workflowRunOutbox.status, "published")));
	},

	// firstPublishedAt and lastPublishedAt are not cleared so that backoff anchors survive recovery churn.
	// nextPublishAttemptRank resets to rank so the returned row is immediately due.
	async returnStaleClaimedToPending(
		_context: DaemonContext,
		params: { ids: NonEmptyArray<string>; claimIdleTimeoutMs: number }
	): Promise<{ workflowRunId: string }[]> {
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

	async markClaimed(namespaceId: string, workflowRunId: WorkflowRunId): Promise<void> {
		await db
			.update(workflowRunOutbox)
			.set({ status: "claimed", claimedAt: Date.now() as TimestampMs })
			.where(and(eq(workflowRunOutbox.namespaceId, namespaceId), eq(workflowRunOutbox.workflowRunId, workflowRunId)));
	},

	async refreshClaim(namespaceId: string, workflowRunId: WorkflowRunId): Promise<void> {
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

	async listDueForRepublish(
		_context: DaemonContext,
		params: { limit: number; cursor?: KeysetStreamCursor }
	): Promise<WorkflowRunOutboxRowPublished[]> {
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

	async listStaleClaimed(
		_context: DaemonContext,
		params: {
			claimIdleTimeoutMs: number;
			limit: number;
			cursor?: KeysetStreamCursor;
		}
	): Promise<WorkflowRunOutboxRowClaimed[]> {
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

	async listAgedOutUnclaimed(_context: DaemonContext, params: { maxId: string; limit: number; cursorId?: string }) {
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

	async getByWorkflowRunId(params: {
		namespaceId: string;
		workflowRunId: string;
	}): Promise<WorkflowRunOutboxRow | null> {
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

	async deleteByWorkflowRunId(params: { namespaceId: string; workflowRunId: string }): Promise<void> {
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
	 * 2. Walk along the line and take the first 3, skipping any that another worker is claiming.
	 *    If another worker is claiming a1, this one takes:
	 *
	 *   [b1, a2, b2]
	 *
	 * 3. Mark those as claimed.
	 *
	 * Several workers can build the same line, so it is longer than `limit`. That way a worker still
	 * has enough runs left after skipping some.
	 */
	async claimPending(namespaceId: string, filters: ClaimFilter, limit: number) {
		const pools = isNonEmptyArray(filters.pools) ? filters.pools : [null];
		const candidateLimit = limit + SPARE_CLAIM_CANDIDATES;
		const queues = filters.workflows.flatMap((workflow) => pools.map((pool) => ({ workflow, pool })));

		// Shuffled, so that a worker with room for one run doesn't always claim from the same queue.
		const queueEntriesQueries = shuffleArray(queues).map(({ workflow, pool }, queueIndex) => {
			// One query per queue. A single query for all of them makes Postgres sort every pending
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
				// Keep pool here. Without it, Postgres sorts every pending run when pool is null.
				.orderBy(workflowRunOutbox.pool, workflowRunOutbox.rank, workflowRunOutbox.id)
				.limit(candidateLimit);
			return sql`
				select id, row_number() over (order by rank, id) as turn, cast(${queueIndex} as integer) as queue_index
				from ${lowestRankedEntries} as lowest_ranked_entry
			`;
		});

		// Grouped by id, so that a queue requested twice doesn't use up the limit.
		const candidates = db
			.select({
				entryId: sql<string>`id`.as("entry_id"),
				turn: sql`min(turn)`.as("turn"),
				queueIndex: sql`min(queue_index)`.as("queue_index"),
			})
			.from(sql`(${sql.join(queueEntriesQueries, sql` union all `)}) as queue_entry`)
			.groupBy(sql`id`)
			.orderBy(sql`min(turn)`, sql`min(queue_index)`)
			.limit(candidateLimit)
			.as("candidate");

		// Waiting for a locked run could deadlock, because workers go through the queues in different
		// orders. It is also pointless: by the time the wait ends, the other worker has the run.
		const claimableEntries = db
			.$with("claimable_entry")
			.as(
				db
					.select({ id: workflowRunOutbox.id })
					.from(workflowRunOutbox)
					.innerJoin(candidates, eq(candidates.entryId, workflowRunOutbox.id))
					.where(eq(workflowRunOutbox.status, "pending"))
					.orderBy(candidates.turn, candidates.queueIndex)
					.limit(limit)
					.for("update", { of: workflowRunOutbox, skipLocked: true })
			);

		return db
			.with(claimableEntries)
			.update(workflowRunOutbox)
			.set({ status: "claimed", claimedAt: Date.now() as TimestampMs })
			.where(
				and(
					eq(workflowRunOutbox.status, "pending"),
					inArray(workflowRunOutbox.id, db.select({ id: claimableEntries.id }).from(claimableEntries))
				)
			)
			.returning({ workflowRunId: workflowRunOutbox.workflowRunId });
	},
});

export type WorkflowRunOutboxRepository = ReturnType<typeof createWorkflowRunOutboxRepository>;

// An update locks rows in whatever order Postgres reads them, whatever order they are listed in, so
// two updates of the same rows can deadlock. An update that locks its rows through this first
// takes them in id order.
function lockPendingInIdOrder(db: PgDb, filter: SQL | undefined) {
	return db.$with("locked_entry").as(
		db
			.select({ id: workflowRunOutbox.id })
			.from(workflowRunOutbox)
			.where(and(eq(workflowRunOutbox.status, "pending"), filter))
			.orderBy(workflowRunOutbox.id)
			.for("update")
	);
}
