import { eq, getTableColumns } from "drizzle-orm";

import { toWorkflowRunState } from "../../lib/state-transition-row";
import type {
	TerminalChildRunSignalOrWaitTimeoutRepository,
	TerminalChildRunSignalOrWaitTimeoutRowInsert,
} from "../../types/terminal-child-run-signal-or-wait-timeout";
import type { SqliteDb } from "../provider";
import { terminalChildRunSignalOrWaitTimeout, workflowRunOrTaskStateTransition } from "../schema";

export const createTerminalChildRunSignalOrWaitTimeoutRepository = (
	db: SqliteDb
): TerminalChildRunSignalOrWaitTimeoutRepository => ({
	async insert(
		input: TerminalChildRunSignalOrWaitTimeoutRowInsert | TerminalChildRunSignalOrWaitTimeoutRowInsert[]
	): Promise<void> {
		const values = Array.isArray(input) ? input : [input];
		await db.insert(terminalChildRunSignalOrWaitTimeout).values(values);
	},

	async listByParentRunIdWithChildState(parentRunId) {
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
