import { and, asc, count, desc, eq, inArray, max } from "drizzle-orm";

import { toWorkflowRunOrTaskStateTransitionRow } from "../../lib/state-transition-row";
import type { WorkflowRunOrTaskStateTransitionRepository } from "../../types/workflow-run-or-task-state-transition";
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

	async listByRunId(runId, limit = 50, offset = 0, sort) {
		const direction = sort?.order === "asc" ? asc : desc;

		const [rows, countResult] = await Promise.all([
			db
				.select()
				.from(workflowRunOrTaskStateTransition)
				.where(eq(workflowRunOrTaskStateTransition.workflowRunId, runId))
				.orderBy(
					direction(workflowRunOrTaskStateTransition.revision),
					direction(workflowRunOrTaskStateTransitionTypeOrder(workflowRunOrTaskStateTransition.type)),
					direction(workflowRunOrTaskStateTransition.taskSequence),
					direction(workflowRunOrTaskStateTransition.id)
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
