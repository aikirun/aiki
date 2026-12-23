import type { WorkflowRunState } from "@aikirun/types/workflow";
import { eq, getTableColumns } from "drizzle-orm";

import { toWorkflowRunState } from "../../lib/state-transition-row";
import type { PgDb } from "../provider";
import { childWorkflowRunWait, workflowRunOrTaskStateTransition } from "../schema";

export type ChildWorkflowRunWaitRow = typeof childWorkflowRunWait.$inferSelect;
export type ChildWorkflowRunWaitRowInsert = typeof childWorkflowRunWait.$inferInsert;

export type ChildRunWaitWithState = ChildWorkflowRunWaitRow & {
	childWorkflowRunState: WorkflowRunState | null;
};

export const createChildWorkflowRunWaitRepository = (db: PgDb) => ({
	async insert(input: ChildWorkflowRunWaitRowInsert | ChildWorkflowRunWaitRowInsert[]): Promise<void> {
		const values = Array.isArray(input) ? input : [input];
		await db.insert(childWorkflowRunWait).values(values);
	},

	async listByParentRunIdWithChildState(parentRunId: string): Promise<ChildRunWaitWithState[]> {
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

export type ChildWorkflowRunWaitRepository = ReturnType<typeof createChildWorkflowRunWaitRepository>;
