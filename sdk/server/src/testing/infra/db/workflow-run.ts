import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { Database } from "@aikirun/types/infra/db";

export interface WorkflowRunDueTimes {
	scheduledAt: TimestampMs | null;
	wakeupAt: TimestampMs | null;
	timeoutAt: TimestampMs | null;
	nextAttemptAt: TimestampMs | null;
}

export const NO_DUE_TIMES: WorkflowRunDueTimes = {
	scheduledAt: null,
	wakeupAt: null,
	timeoutAt: null,
	nextAttemptAt: null,
};

export async function readWorkflowRunDueTimes(db: Database, runId: string): Promise<WorkflowRunDueTimes | null> {
	switch (db.provider) {
		case "sqlite": {
			const { readSqliteWorkflowRunDueTimes } = await import("./sqlite/workflow-run");
			return readSqliteWorkflowRunDueTimes(db, runId);
		}
		case "pg": {
			const { readPgWorkflowRunDueTimes } = await import("./pg/workflow-run");
			return readPgWorkflowRunDueTimes(db, runId);
		}
		// case "mysql":
		// 	throw new Error("MySQL support not yet implemented");
		default:
			return db.provider satisfies never;
	}
}

export async function readWorkflowRunStartedAwaitingFixAt(db: Database, runId: string): Promise<TimestampMs | null> {
	switch (db.provider) {
		case "sqlite": {
			const { readSqliteWorkflowRunStartedAwaitingFixAt } = await import("./sqlite/workflow-run");
			return readSqliteWorkflowRunStartedAwaitingFixAt(db, runId);
		}
		case "pg": {
			const { readPgWorkflowRunStartedAwaitingFixAt } = await import("./pg/workflow-run");
			return readPgWorkflowRunStartedAwaitingFixAt(db, runId);
		}
		// case "mysql":
		// 	throw new Error("MySQL support not yet implemented");
		default:
			return db.provider satisfies never;
	}
}

/** Leaves the run's current sleeping state without its duration, as a server that did not keep it in the state saved it. */
export async function clearSleepingStateDuration(db: Database, runId: string): Promise<void> {
	switch (db.provider) {
		case "sqlite": {
			const { clearSqliteSleepingStateDuration } = await import("./sqlite/workflow-run");
			return clearSqliteSleepingStateDuration(db, runId);
		}
		case "pg": {
			const { clearPgSleepingStateDuration } = await import("./pg/workflow-run");
			return clearPgSleepingStateDuration(db, runId);
		}
		// case "mysql":
		// 	throw new Error("MySQL support not yet implemented");
		default:
			return db.provider satisfies never;
	}
}
