import { isNonEmptyArray, type NonEmptyArray } from "@aikirun/lib/collection/array";
import { hashInput } from "@aikirun/lib/crypto";
import type { Logger } from "@aikirun/lib/logger";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { OpaquePayload } from "@aikirun/types/payload";
import type { WorkflowName, WorkflowVersionId } from "@aikirun/types/workflow";
import {
	NON_TERMINAL_WORKFLOW_RUN_STATUSES,
	type WorkflowRunId,
	type WorkflowRunStateScheduled,
	type WorkflowStartOptions,
} from "@aikirun/types/workflow/run";
import { ulid } from "ulidx";

import { bulkGetOrCreateWorkflowsInTx } from "./workflow-service";
import type { TxRepositories } from "../infra/db/types";
import type { WorkflowIdentity } from "../infra/db/types/workflow";
import type { WorkflowRunRowInsert } from "../infra/db/types/workflow-run";
import type { WorkflowRunStateTransitionRowInsert } from "../infra/db/types/workflow-run-or-task-state-transition";
import type { Timer } from "../infra/timer/types";

export interface CancelledRunMeta {
	namespaceId: NamespaceId;
	id: string;
	pool: string | undefined;
	priority: number | undefined;
}

export async function cancelChildRuns(
	runs: NonEmptyArray<CancelledRunMeta>,
	txRepos: TxRepositories,
	logger: Logger
): Promise<Timer[]> {
	if (!isNonEmptyArray(NON_TERMINAL_WORKFLOW_RUN_STATUSES)) {
		return [];
	}

	const runIdsHavingChildren = await txRepos.workflowRun.hasChildRuns(runs, NON_TERMINAL_WORKFLOW_RUN_STATUSES);
	if (runIdsHavingChildren.size === 0) {
		return [];
	}

	const runsHavingChildren = runs.filter((run) => runIdsHavingChildren.has(run.id));
	if (!isNonEmptyArray(runsHavingChildren)) {
		return [];
	}

	logger.debug("Scheduling cancel-child-runs workflows", { "aiki.parentRunIds": runIdsHavingChildren });

	const workflowEntries: WorkflowIdentity[] = [];
	const seenNamespaceIds = new Set<NamespaceId>();

	for (const { namespaceId } of runsHavingChildren) {
		if (!seenNamespaceIds.has(namespaceId)) {
			seenNamespaceIds.add(namespaceId);
			workflowEntries.push({
				namespaceId: namespaceId,
				name: "cancel-child-runs" as WorkflowName,
				versionId: "1.0.0" as WorkflowVersionId,
				source: "system",
			});
		}
	}
	if (!isNonEmptyArray(workflowEntries)) {
		return [];
	}

	const workflows = await bulkGetOrCreateWorkflowsInTx(workflowEntries, txRepos);
	const workflowByNamespaceId = new Map(workflows.map((workflow) => [workflow.namespaceId, workflow]));

	const now = Date.now();

	const workflowRunEntries: WorkflowRunRowInsert[] = [];
	const stateTransitionEntries: WorkflowRunStateTransitionRowInsert[] = [];

	for (const parentRun of runsHavingChildren) {
		const workflow = workflowByNamespaceId.get(parentRun.namespaceId);
		if (!workflow) {
			continue;
		}

		const childrenCancellationRunId = ulid() as WorkflowRunId;
		const cancellationRunStateTransitionId = ulid();

		workflowRunEntries.push({
			id: childrenCancellationRunId,
			namespaceId: parentRun.namespaceId,
			workflowId: workflow.id,
			status: "scheduled",
			clientHasherApplied: false,
			clientCodecApplied: false,
			definitionInputCodecApplied: false,
			input: parentRun.id as unknown as OpaquePayload,
			inputHash: hashInput(parentRun.id),
			options: {
				pool: parentRun.pool,
				priority: parentRun.priority,
				retry: {
					type: "exponential",
					maxAttempts: Number.MAX_SAFE_INTEGER,
					baseDelayMs: 1_000,
					maxDelayMs: 30_000,
				},
			} satisfies WorkflowStartOptions,
			latestStateTransitionId: cancellationRunStateTransitionId,
			scheduledAt: now as TimestampMs,
		});

		stateTransitionEntries.push({
			id: cancellationRunStateTransitionId,
			workflowRunId: childrenCancellationRunId,
			type: "workflow_run",
			attempt: 1,
			revision: 0,
			state: {
				status: "scheduled",
				scheduledAt: now,
				reason: "new",
			} satisfies WorkflowRunStateScheduled,
		});
	}

	if (!isNonEmptyArray(workflowRunEntries) || !isNonEmptyArray(stateTransitionEntries)) {
		return [];
	}

	await txRepos.workflowRun.insert(workflowRunEntries);
	await txRepos.workflowRunOrTaskStateTransition.appendBatch(stateTransitionEntries);

	return workflowRunEntries.map((entry) => ({
		type: "scheduled" as const,
		id: entry.id,
		dueAt: now,
		priority: entry.options?.priority,
	}));
}
