import { asNonEmptyArray, isNonEmptyArray, type NonEmptyArray } from "@aikirun/lib/collection/array";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { WorkflowRunStateStalled } from "@aikirun/types/workflow/run";
import { ulid } from "ulidx";

import { discardStaleTasks } from "./discard-stale-tasks";
import type { TxRepositories } from "../infra/db/types";
import type { WorkflowRunStateTransitionRowInsert } from "../infra/db/types/workflow-run-or-task-state-transition";
import type { DaemonContext } from "../middleware/context";

export async function stallRunsInTx(
	context: DaemonContext,
	runIds: NonEmptyArray<string>,
	fromStatuses: NonEmptyArray<"queued" | "running">,
	txRepos: TxRepositories
): Promise<string[]> {
	const stalledRuns = await txRepos.workflowRun.bulkTransitionToStalled(context, fromStatuses, runIds);
	if (!isNonEmptyArray(stalledRuns)) {
		return [];
	}
	const stalledRunIds = asNonEmptyArray(stalledRuns.map((run) => run.id));

	await discardStaleTasks(stalledRuns, ["running", "awaiting_retry"], txRepos);

	const stallStateTransitionEntries: WorkflowRunStateTransitionRowInsert[] = [];
	const stalledRunStateTransitionUpdates: {
		filter: { namespaceId: NamespaceId; id: string };
		update: { stateTransitionId: string };
	}[] = [];

	for (const run of stalledRuns) {
		const stateTransitionId = ulid();
		stallStateTransitionEntries.push({
			id: stateTransitionId,
			workflowRunId: run.id,
			type: "workflow_run",
			attempt: run.attempts,
			revision: run.revision,
			state: { status: "stalled", reason: "aged_out" } satisfies WorkflowRunStateStalled,
		});
		stalledRunStateTransitionUpdates.push({
			filter: { namespaceId: run.namespaceId as NamespaceId, id: run.id },
			update: { stateTransitionId },
		});
	}

	if (isNonEmptyArray(stallStateTransitionEntries) && isNonEmptyArray(stalledRunStateTransitionUpdates)) {
		await txRepos.workflowRunOrTaskStateTransition.appendBatch(stallStateTransitionEntries);
		await txRepos.workflowRun.bulkSetLatestStateTransitionId(stalledRunStateTransitionUpdates);
	}

	return stalledRunIds;
}
