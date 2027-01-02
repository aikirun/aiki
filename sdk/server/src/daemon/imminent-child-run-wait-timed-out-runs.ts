import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import { asNonEmptyArray, chunkLazy, isNonEmptyArray } from "@aikirun/lib/collection/array";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { Publisher } from "@aikirun/types/infra/queue";
import type { TimerPriorityQueue } from "@aikirun/types/infra/timer";
import type { WorkflowRunState, WorkflowRunStateQueued } from "@aikirun/types/workflow/run";
import { ulid } from "ulidx";

import { publishOutboxEntries, type RepublishBackoff } from "./publish-pending-outbox-entries";
import type { PageProcessingConfig } from "../config/runtime";
import type { Repositories, TxRepositories } from "../infra/db/types";
import type { TerminalChildRunSignalOrWaitTimeoutRowInsert } from "../infra/db/types/terminal-child-run-signal-or-wait-timeout";
import type { WorkflowRow } from "../infra/db/types/workflow";
import type { WorkflowRunMeta } from "../infra/db/types/workflow-run";
import type { WorkflowRunStateTransitionRowInsert } from "../infra/db/types/workflow-run-or-task-state-transition";
import type { WorkflowRunOutboxRowInsertPending } from "../infra/db/types/workflow-run-outbox";
import { addTimers } from "../infra/timer/add-timers";
import type { Ranked } from "../lib/rank";
import { runConcurrentlyInSpans } from "../lib/span-concurrency";
import { streamTimers } from "../lib/timer-stream";
import type { DaemonContext } from "../middleware/context";

export interface ProcessImminentChildRunWaitTimedOutRunsDeps {
	repos: Repositories;
	publisher?: Publisher;
	timerPriorityQueue?: TimerPriorityQueue;
}

export async function processImminentChildRunWaitTimedOutRuns(
	context: DaemonContext,
	{ repos, publisher, timerPriorityQueue }: ProcessImminentChildRunWaitTimedOutRunsDeps,
	config: PageProcessingConfig & { lookaheadWindowMs: number; overshootMs: number; republishBackoff: RepublishBackoff }
) {
	const { pageSize, lookaheadWindowMs, overshootMs, republishBackoff, chunk } = config;
	const dueBy = (Date.now() + (timerPriorityQueue ? lookaheadWindowMs : 0)) as TimestampMs;

	for await (const { dueNow: runsDueNow, dueSoon: runsDueSoon } of streamTimers(
		(cursor) => repos.workflowRun.listChildRunWaitTimedOutRuns(context, dueBy, pageSize, cursor),
		{ until: (page) => page.length < pageSize }
	)) {
		if (isNonEmptyArray(runsDueNow)) {
			await queueChildRunWaitTimedOutRuns(context, repos, publisher, republishBackoff, runsDueNow, { chunk });
		}

		if (timerPriorityQueue && isNonEmptyArray(runsDueSoon)) {
			const timers = asNonEmptyArray(
				runsDueSoon.map((run) => ({ type: "child_wait_timeout" as const, id: run.id, rank: run.rank }))
			);
			await addTimers(timerPriorityQueue, { timers, overshootMs }, context.logger);
		}
	}
}

export async function queueChildRunWaitTimedOutRuns(
	context: DaemonContext,
	repos: Repositories,
	publisher: Publisher | undefined,
	republishBackoff: RepublishBackoff,
	runs: NonEmptyArray<Ranked<WorkflowRunMeta>>,
	options?: { chunk?: { size?: number; maxConcurrency?: number } }
) {
	const { size: chunkSize = runs.length, maxConcurrency } = options?.chunk ?? {};

	const stateTransitionIds: string[] = [];
	const workflowIdSet = new Set<string>();
	for (const run of runs) {
		stateTransitionIds.push(run.latestStateTransitionId);
		workflowIdSet.add(run.workflowId);
	}
	const workflowIds = Array.from(workflowIdSet) as NonEmptyArray<string>;

	const [stateTransitions, workflows] = await Promise.all([
		repos.workflowRunOrTaskStateTransition.getByIds(stateTransitionIds as NonEmptyArray<string>),
		repos.workflow.getByIds(context, workflowIds),
	]);
	const stateTransitionById = new Map(stateTransitions.map((transition) => [transition.id, transition]));
	const workflowById = new Map(workflows.map((workflow) => [workflow.id, workflow]));

	await runConcurrentlyInSpans(
		context,
		chunkLazy(runs, chunkSize),
		async (chunk, spanCtx) => {
			try {
				await processChunk(spanCtx, repos, publisher, republishBackoff, chunk, stateTransitionById, workflowById);
			} catch (err) {
				spanCtx.logger.warn("Failed to queue runs whose child run wait timed out, will retry", {
					err,
					"aiki.chunkSize": chunk.length,
				});
			}
		},
		maxConcurrency ? { concurrency: maxConcurrency } : undefined
	);
}

async function processChunk(
	context: DaemonContext,
	repos: Repositories,
	publisher: Publisher | undefined,
	republishBackoff: RepublishBackoff,
	runs: NonEmptyArray<Ranked<WorkflowRunMeta>>,
	stateTransitionById: Map<string, { id: string; state: unknown }>,
	workflowById: Map<string, WorkflowRow>
): Promise<void> {
	const timedOutAt = Date.now() as TimestampMs;

	const childRunWaitEntries: TerminalChildRunSignalOrWaitTimeoutRowInsert[] = [];
	const stateTransitionEntries: WorkflowRunStateTransitionRowInsert[] = [];
	const workflowRunUpdates: Array<{ filter: { id: string; revision: number }; update: { stateTransitionId: string } }> =
		[];
	const outboxEntries: WorkflowRunOutboxRowInsertPending[] = [];

	for (const run of runs) {
		const workflow = workflowById.get(run.workflowId);
		if (!workflow) {
			continue;
		}

		const transition = stateTransitionById.get(run.latestStateTransitionId);
		if (!transition) {
			continue;
		}
		const fromState = transition.state as WorkflowRunState;
		if (fromState.status !== "awaiting_child_workflow") {
			continue;
		}

		childRunWaitEntries.push({
			id: ulid(),
			parentWorkflowRunId: run.id,
			childWorkflowRunId: fromState.childWorkflowRunId,
			type: "timeout",
			timedOutAt,
		});

		const stateTransitionId = ulid();
		const toState: WorkflowRunStateQueued = { status: "queued", reason: "child_workflow_wait_timeout" };
		stateTransitionEntries.push({
			id: stateTransitionId,
			workflowRunId: run.id,
			type: "workflow_run",
			attempt: run.attempts,
			revision: run.revision + 1,
			state: toState,
		});
		workflowRunUpdates.push({
			filter: {
				id: run.id,
				revision: run.revision,
			},
			update: {
				stateTransitionId,
			},
		});
		outboxEntries.push({
			id: ulid(),
			namespaceId: run.namespaceId,
			workflowRunId: run.id,
			workflowSource: workflow.source,
			workflowName: workflow.name,
			workflowVersionId: workflow.versionId,
			pool: run.options?.pool,
			rank: run.rank,
			nextPublishAttemptRank: run.rank,
			status: "pending",
		});
	}

	if (!isNonEmptyArray(workflowRunUpdates)) {
		return;
	}

	const insertedOutboxEntries = await repos.transaction(async (txRepos) =>
		transitionToQueuedInTx(
			context,
			{ workflowRunUpdates, childRunWaitEntries, stateTransitionEntries, outboxEntries },
			txRepos
		)
	);

	if (publisher && isNonEmptyArray(insertedOutboxEntries)) {
		await publishOutboxEntries(context, repos, publisher, insertedOutboxEntries, republishBackoff);
	}
}

async function transitionToQueuedInTx(
	context: DaemonContext,
	entries: {
		workflowRunUpdates: NonEmptyArray<{
			filter: { id: string; revision: number };
			update: { stateTransitionId: string };
		}>;
		childRunWaitEntries: TerminalChildRunSignalOrWaitTimeoutRowInsert[];
		stateTransitionEntries: WorkflowRunStateTransitionRowInsert[];
		outboxEntries: WorkflowRunOutboxRowInsertPending[];
	},
	txRepos: TxRepositories
): Promise<WorkflowRunOutboxRowInsertPending[]> {
	const { workflowRunUpdates, childRunWaitEntries, stateTransitionEntries, outboxEntries } = entries;
	const transitionedRuns = await txRepos.workflowRun.bulkTransitionToQueued(
		context,
		"awaiting_child_workflow",
		workflowRunUpdates
	);
	const transitionedRunIds = transitionedRuns.map((run) => run.id);
	if (!isNonEmptyArray(transitionedRunIds)) {
		return [];
	}

	let childRunWaitEntriesToInsert = childRunWaitEntries;
	let stateTransitionEntriesToInsert = stateTransitionEntries;
	let outboxEntriesToInsert = outboxEntries;
	if (transitionedRunIds.length !== stateTransitionEntries.length) {
		const transitionedRunIdsSet = new Set(transitionedRunIds);
		childRunWaitEntriesToInsert = childRunWaitEntries.filter((entry) =>
			transitionedRunIdsSet.has(entry.parentWorkflowRunId)
		);
		stateTransitionEntriesToInsert = stateTransitionEntries.filter((entry) =>
			transitionedRunIdsSet.has(entry.workflowRunId)
		);
		outboxEntriesToInsert = outboxEntries.filter((entry) => transitionedRunIdsSet.has(entry.workflowRunId));
	}

	if (
		!isNonEmptyArray(childRunWaitEntriesToInsert) ||
		!isNonEmptyArray(stateTransitionEntriesToInsert) ||
		!isNonEmptyArray(outboxEntriesToInsert)
	) {
		return [];
	}

	await txRepos.terminalChildRunSignalOrWaitTimeout.insert(childRunWaitEntriesToInsert);
	await txRepos.workflowRunOrTaskStateTransition.appendBatch(stateTransitionEntriesToInsert);
	await txRepos.workflowRunOutbox.createBatch(context, outboxEntriesToInsert);
	return outboxEntriesToInsert;
}
