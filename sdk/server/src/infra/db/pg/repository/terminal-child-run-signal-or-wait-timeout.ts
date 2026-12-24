import type { WorkflowRunState } from "@aikirun/types/workflow";
import { eq, getTableColumns } from "drizzle-orm";

import { toWorkflowRunState } from "../../lib/state-transition-row";
import type { PgDb } from "../provider";
import { terminalChildRunSignalOrWaitTimeout, workflowRunOrTaskStateTransition } from "../schema";

export type TerminalChildRunSignalOrWaitTimeoutRow = typeof terminalChildRunSignalOrWaitTimeout.$inferSelect;
export type TerminalChildRunSignalOrWaitTimeoutRowInsert = typeof terminalChildRunSignalOrWaitTimeout.$inferInsert;

export type TerminalChildRunSignalOrWaitTimeoutWithState = TerminalChildRunSignalOrWaitTimeoutRow & {
	childWorkflowRunState: WorkflowRunState | null;
};

export const createTerminalChildRunSignalOrWaitTimeoutRepository = (db: PgDb) => ({
	async insert(
		input: TerminalChildRunSignalOrWaitTimeoutRowInsert | TerminalChildRunSignalOrWaitTimeoutRowInsert[]
	): Promise<void> {
		const values = Array.isArray(input) ? input : [input];
		await db.insert(terminalChildRunSignalOrWaitTimeout).values(values);
	},

	async listByParentRunIdWithChildState(parentRunId: string): Promise<TerminalChildRunSignalOrWaitTimeoutWithState[]> {
		// TODO: explore loading in chunks
		const rows = await db
			.select({
				...getTableColumns(terminalChildRunSignalOrWaitTimeout),
				childWorkflowRunState: workflowRunOrTaskStateTransition.state,
			})
			.from(terminalChildRunSignalOrWaitTimeout)
			.leftJoin(
				workflowRunOrTaskStateTransition,
				eq(terminalChildRunSignalOrWaitTimeout.childWorkflowRunStateTransitionId, workflowRunOrTaskStateTransition.id)
			)
			.where(eq(terminalChildRunSignalOrWaitTimeout.parentWorkflowRunId, parentRunId))
			.orderBy(terminalChildRunSignalOrWaitTimeout.id)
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

export type TerminalChildRunSignalOrWaitTimeoutRepository = ReturnType<
	typeof createTerminalChildRunSignalOrWaitTimeoutRepository
>;
