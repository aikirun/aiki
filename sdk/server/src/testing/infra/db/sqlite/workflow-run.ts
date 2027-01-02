import type { SqliteClient } from "@aikirun/lib/db/sqlite";
import type { Database } from "@aikirun/types/infra/db";
import { INTERNAL } from "@aikirun/types/symbols";
import { eq, sql } from "drizzle-orm";

import { createSqliteHandle } from "../../../../infra/db/sqlite/provider";
import { workflowRun, workflowRunOrTaskStateTransition } from "../../../../infra/db/sqlite/schema";

export async function readSqliteWorkflowRunDueTimes(db: Database, runId: string) {
	const client = db[INTERNAL].client as SqliteClient;
	const rows = await createSqliteHandle(client)
		.select({
			scheduledAt: workflowRun.scheduledAt,
			wakeupAt: workflowRun.wakeupAt,
			timeoutAt: workflowRun.timeoutAt,
			nextAttemptAt: workflowRun.nextAttemptAt,
		})
		.from(workflowRun)
		.where(eq(workflowRun.id, runId))
		.limit(1);
	return rows[0] ?? null;
}

export async function readSqliteWorkflowRunStartedAwaitingFixAt(db: Database, runId: string) {
	const [run] = await createSqliteHandle(db[INTERNAL].client as SqliteClient)
		.select({ startedAwaitingFixAt: workflowRun.startedAwaitingFixAt })
		.from(workflowRun)
		.where(eq(workflowRun.id, runId))
		.limit(1);
	if (!run) {
		throw new Error(`Workflow run not found: ${runId}`);
	}
	return run.startedAwaitingFixAt;
}

export async function clearSqliteSleepingStateDuration(db: Database, runId: string): Promise<void> {
	const handle = createSqliteHandle(db[INTERNAL].client as SqliteClient);
	const [run] = await handle
		.select({ latestStateTransitionId: workflowRun.latestStateTransitionId })
		.from(workflowRun)
		.where(eq(workflowRun.id, runId))
		.limit(1);
	if (!run) {
		throw new Error(`Workflow run not found: ${runId}`);
	}
	await handle
		.update(workflowRunOrTaskStateTransition)
		.set({ state: sql`json_remove(${workflowRunOrTaskStateTransition.state}, '$.durationMs')` })
		.where(eq(workflowRunOrTaskStateTransition.id, run.latestStateTransitionId));
}
