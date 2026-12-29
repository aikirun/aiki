import { and, asc, desc, eq, gt, gte, inArray, lt, lte, max, or, type SQL } from "drizzle-orm";

import { WORKFLOW_RUN_OR_TASK_STATE_TRANSITION_TYPES } from "../../constants/workflow-run-or-task-state-transition";
import { toWorkflowRunOrTaskStateTransitionRow } from "../../lib/state-transition-row";
import type {
	WorkflowRunOrTaskStateTransitionListCursor,
	WorkflowRunOrTaskStateTransitionRepository,
} from "../../types/workflow-run-or-task-state-transition";
import type { SqliteDb } from "../provider";
import { workflowRunOrTaskStateTransition, workflowRunOrTaskStateTransitionTypeOrder } from "../schema";

export const createWorkflowRunOrTaskStateTransitionRepository = (
	db: SqliteDb
): WorkflowRunOrTaskStateTransitionRepository => ({
	async append(input) {
		await db.insert(workflowRunOrTaskStateTransition).values(input);
	},

	async appendBatch(inputs) {
		await db.insert(workflowRunOrTaskStateTransition).values(inputs);
	},

	async getById(id) {
		const result = await db
			.select()
			.from(workflowRunOrTaskStateTransition)
			.where(eq(workflowRunOrTaskStateTransition.id, id))
			.limit(1);
		const row = result[0];
		return row ? toWorkflowRunOrTaskStateTransitionRow(row) : null;
	},

	async getByIds(ids) {
		const rows = await db
			.select()
			.from(workflowRunOrTaskStateTransition)
			.where(inArray(workflowRunOrTaskStateTransition.id, ids));
		return rows.map(toWorkflowRunOrTaskStateTransitionRow);
	},

	async getLatestTaskSequence(runId, revision) {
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

	async listByRunId(runId, limit = 50, cursor, sort) {
		const order = sort?.order ?? "desc";
		const direction = order === "asc" ? asc : desc;

		const rows = await db
			.select()
			.from(workflowRunOrTaskStateTransition)
			.where(
				and(
					eq(workflowRunOrTaskStateTransition.workflowRunId, runId),
					cursor ? comesAfterCursor(cursor, order) : undefined
				)
			)
			.orderBy(
				direction(workflowRunOrTaskStateTransition.revision),
				direction(workflowRunOrTaskStateTransitionTypeOrder(workflowRunOrTaskStateTransition.type)),
				direction(workflowRunOrTaskStateTransition.taskSequence),
				direction(workflowRunOrTaskStateTransition.id)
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
	const typeComesAfter = comesAfter(
		workflowRunOrTaskStateTransitionTypeOrder(workflowRunOrTaskStateTransition.type),
		WORKFLOW_RUN_OR_TASK_STATE_TRANSITION_TYPES.indexOf(cursor.type)
	);
	switch (cursor.type) {
		case "workflow_run": {
			// Every run transition has a revision of its own, so no other run transition ties with the cursor.
			return and(
				atOrAfterCursorRevision,
				or(comesAfter(workflowRunOrTaskStateTransition.revision, cursor.revision), and(sameRevision, typeComesAfter))
			);
		}
		case "task": {
			const sameType = eq(workflowRunOrTaskStateTransition.type, cursor.type);
			const sameTaskSequence = eq(workflowRunOrTaskStateTransition.taskSequence, cursor.taskSequence);
			return and(
				atOrAfterCursorRevision,
				or(
					comesAfter(workflowRunOrTaskStateTransition.revision, cursor.revision),
					and(sameRevision, typeComesAfter),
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
