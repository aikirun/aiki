import { isNonEmptyArray, type NonEmptyArray } from "@aikirun/lib/collection/array";
import type { SerializableError } from "@aikirun/lib/serializable";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { WorkflowRunStateStalled } from "@aikirun/types/workflow/run";
import { ulid } from "ulidx";

import type { TxRepositories } from "../infra/db/types";
import type { WorkflowRunStateTransitionRowInsert } from "../infra/db/types/workflow-run-or-task-state-transition";
import type { DaemonContext } from "../middleware/context";

type StallRunsParams =
	| { reason: "aged_out"; runIds: NonEmptyArray<string>; fromStatuses: NonEmptyArray<"queued" | "running"> }
	| {
			reason: "awaiting_fix_aged_out";
			runs: NonEmptyArray<{ id: string; revision: number; error: SerializableError }>;
	  };

interface StalledRun {
	id: string;
	namespaceId: string;
	revision: number;
	attempts: number;
	state: WorkflowRunStateStalled;
}

export async function stallRunsInTx(
	context: DaemonContext,
	params: StallRunsParams,
	txRepos: TxRepositories
): Promise<string[]> {
	const stalledRuns = await transitionToStalled(context, params, txRepos);
	if (!isNonEmptyArray(stalledRuns)) {
		return [];
	}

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
			state: run.state,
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

	return stalledRuns.map((run) => run.id);
}

async function transitionToStalled(
	context: DaemonContext,
	params: StallRunsParams,
	txRepos: TxRepositories
): Promise<StalledRun[]> {
	switch (params.reason) {
		case "aged_out": {
			const runs = await txRepos.workflowRun.bulkTransitionToStalled(context, params.fromStatuses, params.runIds);
			return runs.map((run) => ({ ...run, state: { status: "stalled", reason: "aged_out" } }));
		}
		case "awaiting_fix_aged_out": {
			const errorByRunId = new Map(params.runs.map((run) => [run.id, run.error]));
			const runs = await txRepos.workflowRun.bulkTransitionAwaitingFixToStalled(context, params.runs);
			return runs.map((run) => {
				const error = errorByRunId.get(run.id);
				if (!error) {
					throw new Error(`Run ${run.id} was stalled unexpectedly`);
				}
				return { ...run, state: { status: "stalled", reason: "awaiting_fix_aged_out", error } };
			});
		}
		default:
			return params satisfies never;
	}
}
