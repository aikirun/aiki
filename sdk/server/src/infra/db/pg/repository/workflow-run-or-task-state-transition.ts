import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import type { WorkflowRunState } from "@aikirun/types/workflow/run";
import type { TaskState } from "@aikirun/types/workflow/task";
import { and, count, eq, inArray, max, sql } from "drizzle-orm";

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
		offset = 0,
		sort?: { order: "asc" | "desc" }
	): Promise<{ rows: WorkflowRunOrTaskStateTransitionRow[]; total: number }> {
		const sortOrder = sql.raw(sort?.order ?? "desc");

		const [rows, countResult] = await Promise.all([
			db
				.select()
				.from(workflowRunOrTaskStateTransition)
				.where(eq(workflowRunOrTaskStateTransition.workflowRunId, runId))
				// The type enum declares workflow_run before task, so within one revision the run's
				// transition sorts before the task transitions stamped with the revision it produced,
				// and those sort in the order the worker executing the run numbered them.
				.orderBy(
					sql`${workflowRunOrTaskStateTransition.revision} ${sortOrder}`,
					sql`${workflowRunOrTaskStateTransition.type} ${sortOrder}`,
					sql`${workflowRunOrTaskStateTransition.taskSequence} ${sortOrder}`,
					sql`${workflowRunOrTaskStateTransition.id} ${sortOrder}`
				)
				.limit(limit)
				.offset(offset),
			db
				.select({ count: count() })
				.from(workflowRunOrTaskStateTransition)
				.where(eq(workflowRunOrTaskStateTransition.workflowRunId, runId)),
		]);

		return { rows: rows.map(toWorkflowRunOrTaskStateTransitionRow), total: countResult[0]?.count ?? 0 };
	},
});

export type WorkflowRunOrTaskStateTransitionRepository = ReturnType<
	typeof createWorkflowRunOrTaskStateTransitionRepository
>;
