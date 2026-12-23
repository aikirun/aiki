import { eq, getTableColumns } from "drizzle-orm";

import { toWorkflowRunState } from "../../lib/state-transition-row";
import type {
	ChildWorkflowRunWaitRepository,
	ChildWorkflowRunWaitRowInsert,
} from "../../types/child-workflow-run-wait";
import type { SqliteDb } from "../provider";
import { childWorkflowRunWait, workflowRunOrTaskStateTransition } from "../schema";

export const createChildWorkflowRunWaitRepository = (db: SqliteDb): ChildWorkflowRunWaitRepository => ({
	async insert(input: ChildWorkflowRunWaitRowInsert | ChildWorkflowRunWaitRowInsert[]): Promise<void> {
		const values = Array.isArray(input) ? input : [input];
		await db.insert(childWorkflowRunWait).values(values);
	},

	async listByParentRunIdWithChildState(parentRunId) {
		// TODO: explore loading in chunks
		const rows = await db
			.select({
				...getTableColumns(childWorkflowRunWait),
				childWorkflowRunState: workflowRunOrTaskStateTransition.state,
			})
			.from(childWorkflowRunWait)
			.leftJoin(
				workflowRunOrTaskStateTransition,
				eq(childWorkflowRunWait.childWorkflowRunStateTransitionId, workflowRunOrTaskStateTransition.id)
			)
			.where(eq(childWorkflowRunWait.parentWorkflowRunId, parentRunId))
			.orderBy(childWorkflowRunWait.id)
			.limit(10_000);

		return rows.map((row) => {
			const { childWorkflowRunStateTransitionId, childWorkflowRunState } = row;
			return {
				...row,
				childWorkflowRunState:
					childWorkflowRunStateTransitionId !== null && childWorkflowRunState !== null
						? toWorkflowRunState({ stateTransitionId: childWorkflowRunStateTransitionId, state: childWorkflowRunState })
						: null,
			};
		});
	},
});
