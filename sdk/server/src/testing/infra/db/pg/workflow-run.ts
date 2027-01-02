import type { Database } from "@aikirun/types/infra/db";
import { INTERNAL } from "@aikirun/types/symbols";
import { eq, sql } from "drizzle-orm";

import { createPgHandle, type PgClient } from "../../../../infra/db/pg/provider";
import { workflowRun, workflowRunOrTaskStateTransition } from "../../../../infra/db/pg/schema";

export async function readPgWorkflowRunDueTimes(db: Database, runId: string) {
	const client = db[INTERNAL].client as PgClient;
	const rows = await createPgHandle(client)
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

export async function readPgWorkflowRunStartedAwaitingFixAt(db: Database, runId: string) {
	const [run] = await createPgHandle(db[INTERNAL].client as PgClient)
		.select({ startedAwaitingFixAt: workflowRun.startedAwaitingFixAt })
		.from(workflowRun)
		.where(eq(workflowRun.id, runId))
		.limit(1);
	if (!run) {
		throw new Error(`Workflow run not found: ${runId}`);
	}
	return run.startedAwaitingFixAt;
}

export async function clearPgSleepingStateDuration(db: Database, runId: string): Promise<void> {
	const handle = createPgHandle(db[INTERNAL].client as PgClient);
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
		.set({ state: sql`${workflowRunOrTaskStateTransition.state} - 'durationMs'` })
		.where(eq(workflowRunOrTaskStateTransition.id, run.latestStateTransitionId));
}
