import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { ScheduleListCursor } from "@aikirun/types/api/schedule";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { ScheduleStatus } from "@aikirun/types/schedule";
import { and, eq, getTableColumns, gt, inArray, isNull, lte, sql } from "drizzle-orm";

import { keysetStreamCursorFilter } from "./lib/keyset-stream";
import type { KeysetStreamCursor } from "../../../../lib/keyset-stream";
import type { DaemonContext } from "../../../../middleware/context";
import type { PgDb } from "../provider";
import { schedule, workflow } from "../schema";

export type ScheduleRow = typeof schedule.$inferSelect;
type ScheduleRowInsert = typeof schedule.$inferInsert;
export type ScheduleRowUpdate = Partial<
	Pick<
		ScheduleRowInsert,
		| "status"
		| "latestStateTransitionId"
		| "referenceId"
		| "workflowRunInput"
		| "workflowRunInputHash"
		| "clientHasherApplied"
		| "clientCodecApplied"
		| "definitionInputCodecApplied"
		| "definitionHash"
		| "nextRunAt"
	>
>;
export interface ScheduleOccurrenceUpdate {
	filter: { id: string; nextRunAt: TimestampMs };
	update: { lastOccurrence?: TimestampMs; nextRunAt: TimestampMs };
}

export const createScheduleRepository = (db: PgDb) => ({
	async createIfMissing(input: ScheduleRowInsert): Promise<ScheduleRow | null> {
		const [created] = await db.insert(schedule).values(input).onConflictDoNothing().returning();
		return created ?? null;
	},

	async update(
		namespaceId: NamespaceId,
		filter: { id: string; referenceId?: string | null },
		updates: ScheduleRowUpdate
	): Promise<ScheduleRow | null> {
		const conditions = [eq(schedule.namespaceId, namespaceId)];

		if (filter.id) {
			conditions.push(eq(schedule.id, filter.id));
		}
		if (filter.referenceId !== undefined) {
			if (filter.referenceId === null) {
				conditions.push(isNull(schedule.referenceId));
			} else {
				conditions.push(eq(schedule.referenceId, filter.referenceId));
			}
		}

		const result = await db
			.update(schedule)
			.set(
				updates.latestStateTransitionId === undefined
					? updates
					: { ...updates, revision: sql`${schedule.revision} + 1` }
			)
			.where(and(...conditions))
			.returning();
		return result[0] ?? null;
	},

	async bulkUpdateOccurrence(_context: DaemonContext, entries: NonEmptyArray<ScheduleOccurrenceUpdate>): Promise<void> {
		// An update locks rows in whatever order Postgres reads them, whatever order they are listed in,
		// so two updates of the same schedules can deadlock. Locking them in id order first prevents that.
		const lockedSchedules = db.$with("locked_schedule").as(
			db
				.select({ id: schedule.id })
				.from(schedule)
				.where(
					inArray(
						schedule.id,
						entries.map(({ filter }) => filter.id)
					)
				)
				.orderBy(schedule.id)
				// The lock an update takes. "update" would also block inserts of runs created for the schedule.
				.for("no key update")
		);
		const valueRows = entries.map(({ filter, update }, index) => {
			const expectedNextRunAtIso = new Date(filter.nextRunAt).toISOString();
			const lastOccurrenceIso = update.lastOccurrence ? new Date(update.lastOccurrence).toISOString() : null;
			const nextRunAtIso = new Date(update.nextRunAt).toISOString();
			if (index === 0) {
				return sql`(${filter.id}::text, ${expectedNextRunAtIso}::timestamptz, ${lastOccurrenceIso}::timestamptz, ${nextRunAtIso}::timestamptz)`;
			}
			return sql`(${filter.id}, ${expectedNextRunAtIso}, ${lastOccurrenceIso}, ${nextRunAtIso})`;
		});

		// The update applies only while nextRunAt still holds the value the caller read.
		// Every occurrence advance changes nextRunAt, so an update built from an outdated
		// read matches nothing.
		await db
			.with(lockedSchedules)
			.update(schedule)
			.set({
				nextRunAt: sql`v.next_run_at`,
				lastOccurrence: sql`COALESCE(v.last_occurrence, ${schedule.lastOccurrence})`,
			})
			.from(sql`(VALUES ${sql.join(valueRows, sql`, `)}) AS v(id, expected_next_run_at, last_occurrence, next_run_at)`)
			.where(
				and(
					sql`${schedule.id} = v.id`,
					sql`${schedule.nextRunAt} = v.expected_next_run_at`,
					inArray(schedule.id, db.select({ id: lockedSchedules.id }).from(lockedSchedules))
				)
			);
	},

	async get(
		namespaceId: NamespaceId,
		filter: { id?: string; referenceId?: string | null },
		options?: { lock?: "update" }
	): Promise<ScheduleRow | null> {
		const conditions = [eq(schedule.namespaceId, namespaceId)];

		if (filter.id) {
			conditions.push(eq(schedule.id, filter.id));
		}
		if (filter.referenceId !== undefined) {
			if (filter.referenceId === null) {
				conditions.push(isNull(schedule.referenceId));
			} else {
				conditions.push(eq(schedule.referenceId, filter.referenceId));
			}
		}

		const query = db
			.select()
			.from(schedule)
			.where(and(...conditions))
			.limit(1);

		const result = options?.lock ? await query.for(options.lock) : await query;
		return result[0] ?? null;
	},

	async listByDefinitionHashes(
		namespaceId: NamespaceId,
		definitionHashes: NonEmptyArray<string>,
		options?: { lock?: "update" }
	): Promise<ScheduleRow[]> {
		const query = db
			.select()
			.from(schedule)
			.where(and(eq(schedule.namespaceId, namespaceId), inArray(schedule.definitionHash, definitionHashes)));

		return options?.lock ? await query.for(options.lock) : await query;
	},

	async listByFilters(
		namespaceId: NamespaceId,
		filter: {
			id?: string;
			referenceId?: string;
			status?: ScheduleStatus;
			workflowId?: string;
		},
		page: { limit: number; cursor?: ScheduleListCursor }
	) {
		const conditions = [eq(schedule.namespaceId, namespaceId)];

		if (page.cursor) {
			conditions.push(gt(schedule.id, page.cursor.id));
		}

		if (filter.id) {
			conditions.push(eq(schedule.id, filter.id));
		}
		if (filter.referenceId) {
			conditions.push(eq(schedule.referenceId, filter.referenceId));
		}
		if (filter.status) {
			conditions.push(eq(schedule.status, filter.status));
		}
		if (filter.workflowId) {
			conditions.push(eq(schedule.workflowId, filter.workflowId));
		}

		return db
			.select({
				schedule: getTableColumns(schedule),
				workflow: {
					workflowSource: workflow.source,
					workflowName: workflow.name,
					workflowVersionId: workflow.versionId,
				},
			})
			.from(schedule)
			.innerJoin(workflow, eq(schedule.workflowId, workflow.id))
			.where(and(...conditions))
			.orderBy(schedule.id)
			.limit(page.limit);
	},

	async listActiveByIds(_context: DaemonContext, ids: NonEmptyArray<string>) {
		return db
			.select({
				schedule: getTableColumns(schedule),
				workflow: {
					workflowSource: workflow.source,
					workflowName: workflow.name,
					workflowVersionId: workflow.versionId,
				},
			})
			.from(schedule)
			.innerJoin(workflow, eq(schedule.workflowId, workflow.id))
			.where(and(eq(schedule.status, "active"), inArray(schedule.id, ids)));
	},

	async listDueSchedules(_context: DaemonContext, dueBy: TimestampMs, limit: number, cursor?: KeysetStreamCursor) {
		return db
			.select({
				schedule: getTableColumns(schedule),
				workflow: {
					workflowSource: workflow.source,
					workflowName: workflow.name,
					workflowVersionId: workflow.versionId,
				},
			})
			.from(schedule)
			.innerJoin(workflow, eq(schedule.workflowId, workflow.id))
			.where(
				and(
					eq(schedule.status, "active"),
					lte(schedule.nextRunAt, dueBy),
					keysetStreamCursorFilter(schedule.nextRunAt, schedule.id, cursor)
				)
			)
			.orderBy(schedule.nextRunAt, schedule.id)
			.limit(limit);
	},

	async getByIdWithWorkflow(namespaceId: NamespaceId, id: string) {
		const result = await db
			.select({
				schedule: getTableColumns(schedule),
				workflow: {
					workflowSource: workflow.source,
					workflowName: workflow.name,
					workflowVersionId: workflow.versionId,
				},
			})
			.from(schedule)
			.innerJoin(workflow, eq(schedule.workflowId, workflow.id))
			.where(and(eq(schedule.namespaceId, namespaceId), eq(schedule.id, id)))
			.limit(1);
		return result[0] ?? null;
	},

	async getByReferenceIdWithWorkflow(namespaceId: NamespaceId, referenceId: string) {
		const result = await db
			.select({
				schedule: getTableColumns(schedule),
				workflow: {
					workflowSource: workflow.source,
					workflowName: workflow.name,
					workflowVersionId: workflow.versionId,
				},
			})
			.from(schedule)
			.innerJoin(workflow, eq(schedule.workflowId, workflow.id))
			.where(and(eq(schedule.namespaceId, namespaceId), eq(schedule.referenceId, referenceId)))
			.limit(1);
		return result[0] ?? null;
	},
});

export type ScheduleRepository = ReturnType<typeof createScheduleRepository>;
