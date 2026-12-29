import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import type { WorkflowRunState } from "@aikirun/types/workflow/run";
import type { TaskState } from "@aikirun/types/workflow/task";
import { and, eq, gt, gte, inArray, lt, lte, max, or, type SQL, sql } from "drizzle-orm";

import { toWorkflowRunOrTaskStateTransitionRow } from "../../lib/state-transition-row";
import type { PgDb } from "../provider";
import { workflowRunOrTaskStateTransition } from "../schema";

export type WorkflowRunOrTaskStateTransitionRowSelect = typeof workflowRunOrTaskStateTransition.$inferSelect;
type _WorkflowRunOrTaskStateTransitionRowInsert = typeof workflowRunOrTaskStateTransition.$inferInsert;
type EntityColumn = "type" | "taskId" | "taskSequence" | "state";

export type WorkflowRunStateTransitionRow = Omit<WorkflowRunOrTaskStateTransitionRowSelect, EntityColumn> & {
	type: "workflow_run";
	taskId: null;
	taskSequence: null;
	state: WorkflowRunState;
};
export type TaskStateTransitionRow = Omit<WorkflowRunOrTaskStateTransitionRowSelect, EntityColumn> & {
	type: "task";
	taskId: string;
	taskSequence: number;
	state: TaskState;
};
export type WorkflowRunOrTaskStateTransitionRow = WorkflowRunStateTransitionRow | TaskStateTransitionRow;

export type WorkflowRunOrTaskStateTransitionListCursor =
	| Pick<WorkflowRunStateTransitionRow, "id" | "revision" | "type" | "taskSequence">
	| Pick<TaskStateTransitionRow, "id" | "revision" | "type" | "taskSequence">;

export type WorkflowRunStateTransitionRowInsert = Omit<_WorkflowRunOrTaskStateTransitionRowInsert, EntityColumn> & {
	type: "workflow_run";
	state: WorkflowRunState;
};
export type TaskStateTransitionRowInsert = Omit<_WorkflowRunOrTaskStateTransitionRowInsert, EntityColumn> & {
	type: "task";
	taskId: string;
	taskSequence: number;
	state: TaskState;
};
export type WorkflowRunOrTaskStateTransitionRowInsert =
	| WorkflowRunStateTransitionRowInsert
	| TaskStateTransitionRowInsert;

export const createWorkflowRunOrTaskStateTransitionRepository = (db: PgDb) => ({
	async append(input: WorkflowRunOrTaskStateTransitionRowInsert): Promise<void> {
		await db.insert(workflowRunOrTaskStateTransition).values(input);
	},

	async appendBatch(inputs: NonEmptyArray<WorkflowRunOrTaskStateTransitionRowInsert>): Promise<void> {
		await db.insert(workflowRunOrTaskStateTransition).values(inputs);
	},

	async getById(id: string): Promise<WorkflowRunOrTaskStateTransitionRow | null> {
		const result = await db
			.select()
			.from(workflowRunOrTaskStateTransition)
			.where(eq(workflowRunOrTaskStateTransition.id, id))
			.limit(1);
		const row = result[0];
		return row ? toWorkflowRunOrTaskStateTransitionRow(row) : null;
	},

	async getByIds(ids: NonEmptyArray<string>): Promise<WorkflowRunOrTaskStateTransitionRow[]> {
		const rows = await db
			.select()
			.from(workflowRunOrTaskStateTransition)
			.where(inArray(workflowRunOrTaskStateTransition.id, ids));
		return rows.map(toWorkflowRunOrTaskStateTransitionRow);
	},

	async getLatestTaskSequence(runId: string, revision: number): Promise<number | null> {
		const result = await db
			.select({ taskSequence: max(workflowRunOrTaskStateTransition.taskSequence) })
			.from(workflowRunOrTaskStateTransition)
			.where(
				and(
					eq(workflowRunOrTaskStateTransition.workflowRunId, runId),
					eq(workflowRunOrTaskStateTransition.revision, revision),
					eq(workflowRunOrTaskStateTransition.type, "task")
				)
			);
		return result[0]?.taskSequence ?? null;
	},

	async listByRunId(
		runId: string,
		limit = 50,
		cursor?: WorkflowRunOrTaskStateTransitionListCursor,
		sort?: { order: "asc" | "desc" }
	): Promise<{ rows: WorkflowRunOrTaskStateTransitionRow[] }> {
		const order = sort?.order ?? "desc";
		const sortOrder = sql.raw(order);

		const rows = await db
			.select()
			.from(workflowRunOrTaskStateTransition)
			.where(
				and(
					eq(workflowRunOrTaskStateTransition.workflowRunId, runId),
					cursor ? comesAfterCursor(cursor, order) : undefined
				)
			)
			// The type enum declares workflow_run before task, so within one revision the run's
			// transition sorts before the task transitions stamped with the revision it produced,
			// and those sort in the order the worker executing the run numbered them.
			.orderBy(
				sql`${workflowRunOrTaskStateTransition.revision} ${sortOrder}`,
				sql`${workflowRunOrTaskStateTransition.type} ${sortOrder}`,
				sql`${workflowRunOrTaskStateTransition.taskSequence} ${sortOrder}`,
				sql`${workflowRunOrTaskStateTransition.id} ${sortOrder}`
			)
			.limit(limit);

		return { rows: rows.map(toWorkflowRunOrTaskStateTransitionRow) };
	},
});

// Must match the order listByRunId sorts in.
function comesAfterCursor(cursor: WorkflowRunOrTaskStateTransitionListCursor, order: "asc" | "desc"): SQL | undefined {
	const comesAfter = order === "asc" ? gt : lt;
	// Implied by the conditions below. It lets the database start reading the index at the cursor's revision
	// instead of at the run's first transition.
	const atOrAfterCursorRevision = (order === "asc" ? gte : lte)(
		workflowRunOrTaskStateTransition.revision,
		cursor.revision
	);
	const sameRevision = eq(workflowRunOrTaskStateTransition.revision, cursor.revision);
	switch (cursor.type) {
		case "workflow_run": {
			// Every run transition has a revision of its own, so no other run transition ties with the cursor.
			return and(
				atOrAfterCursorRevision,
				or(
					comesAfter(workflowRunOrTaskStateTransition.revision, cursor.revision),
					and(sameRevision, comesAfter(workflowRunOrTaskStateTransition.type, cursor.type))
				)
			);
		}
		case "task": {
			const sameType = eq(workflowRunOrTaskStateTransition.type, cursor.type);
			const sameTaskSequence = eq(workflowRunOrTaskStateTransition.taskSequence, cursor.taskSequence);
			return and(
				atOrAfterCursorRevision,
				or(
					comesAfter(workflowRunOrTaskStateTransition.revision, cursor.revision),
					and(sameRevision, comesAfter(workflowRunOrTaskStateTransition.type, cursor.type)),
					and(sameRevision, sameType, comesAfter(workflowRunOrTaskStateTransition.taskSequence, cursor.taskSequence)),
					and(sameRevision, sameType, sameTaskSequence, comesAfter(workflowRunOrTaskStateTransition.id, cursor.id))
				)
			);
		}
		default: {
			return cursor satisfies never;
		}
	}
}

export type WorkflowRunOrTaskStateTransitionRepository = ReturnType<
	typeof createWorkflowRunOrTaskStateTransitionRepository
>;
