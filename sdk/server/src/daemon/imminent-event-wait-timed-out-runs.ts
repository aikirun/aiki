import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import { asNonEmptyArray, chunkLazy, isNonEmptyArray } from "@aikirun/lib/collection/array";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { Publisher } from "@aikirun/types/infra/queue";
import type { TimerPriorityQueue } from "@aikirun/types/infra/timer";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { WorkflowRunId, WorkflowRunState, WorkflowRunStateQueued } from "@aikirun/types/workflow/run";
import { ulid } from "ulidx";

import { publishOutboxEntries, type RepublishBackoff } from "./publish-pending-outbox-entries";
import type { PageProcessingConfig } from "../config/runtime";
import type { Repositories, TxRepositories } from "../infra/db/types";
import type { EventOrWaitTimeoutRowInsert } from "../infra/db/types/event-or-wait-timeout";
import type { WorkflowRow } from "../infra/db/types/workflow";
import type { WorkflowRunMeta } from "../infra/db/types/workflow-run";
import type { WorkflowRunStateTransitionRowInsert } from "../infra/db/types/workflow-run-or-task-state-transition";
import type { WorkflowRunOutboxRowInsertPending } from "../infra/db/types/workflow-run-outbox";
import { addTimers } from "../infra/timer/add-timers";
import type { Ranked } from "../lib/rank";
import { runConcurrentlyInSpans } from "../lib/span-concurrency";
import { streamTimers } from "../lib/timer-stream";
import type { DaemonContext } from "../middleware/context";

export interface ProcessImminentEventWaitTimedOutRunsDeps {
	repos: Repositories;
	publisher?: Publisher;
	timerPriorityQueue?: TimerPriorityQueue;
}

export async function processImminentEventWaitTimedOutRuns(
	context: DaemonContext,
	{ repos, publisher, timerPriorityQueue }: ProcessImminentEventWaitTimedOutRunsDeps,
	config: PageProcessingConfig & { lookaheadWindowMs: number; overshootMs: number; republishBackoff: RepublishBackoff }
) {
	const { pageSize, lookaheadWindowMs, overshootMs, republishBackoff, chunk } = config;
	const dueBy = (Date.now() + (timerPriorityQueue ? lookaheadWindowMs : 0)) as TimestampMs;

	for await (const { dueNow: runsDueNow, dueSoon: runsDueSoon } of streamTimers(
		(cursor) => repos.workflowRun.listEventWaitTimedOutRuns(context, dueBy, pageSize, cursor),
		{ until: (page) => page.length < pageSize }
	)) {
		if (isNonEmptyArray(runsDueNow)) {
			await queueEventWaitTimedOutRuns(context, repos, publisher, republishBackoff, runsDueNow, { chunk });
		}

		if (timerPriorityQueue && isNonEmptyArray(runsDueSoon)) {
			const timers = asNonEmptyArray(
				runsDueSoon.map((run) => ({ type: "event_wait_timeout" as const, id: run.id, rank: run.rank }))
			);
			await addTimers(timerPriorityQueue, { timers, overshootMs }, context.logger);
		}
	}
}

export async function queueEventWaitTimedOutRuns(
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
				spanCtx.logger.warn("Failed to queue runs whose event wait timed out, will retry", {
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

	const eventWaitEntries: Omit<EventOrWaitTimeoutRowInsert, "signalSequence">[] = [];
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
		if (fromState.status !== "awaiting_event") {
			continue;
		}

		eventWaitEntries.push({
			id: ulid(),
			workflowRunId: run.id,
			name: fromState.eventName,
			type: "timeout",
			clientCodecApplied: false,
			timedOutAt,
		});

		const stateTransitionId = ulid();
		const toState: WorkflowRunStateQueued = { status: "queued", reason: "event_wait_timeout" };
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
			{ workflowRunUpdates, eventWaitEntries, stateTransitionEntries, outboxEntries },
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
		eventWaitEntries: Omit<EventOrWaitTimeoutRowInsert, "signalSequence">[];
		stateTransitionEntries: WorkflowRunStateTransitionRowInsert[];
		outboxEntries: WorkflowRunOutboxRowInsertPending[];
	},
	txRepos: TxRepositories
): Promise<WorkflowRunOutboxRowInsertPending[]> {
	const { workflowRunUpdates, eventWaitEntries, stateTransitionEntries, outboxEntries } = entries;
	const transitionedRuns = await txRepos.workflowRun.bulkTransitionToQueued(
		context,
		"awaiting_event",
		workflowRunUpdates
	);
	const transitionedRunIds = transitionedRuns.map((run) => run.id);
	if (!isNonEmptyArray(transitionedRunIds)) {
		return [];
	}

	let eventWaitEntriesToInsert = eventWaitEntries;
	let stateTransitionEntriesToInsert = stateTransitionEntries;
	let outboxEntriesToInsert = outboxEntries;
	if (transitionedRunIds.length !== stateTransitionEntries.length) {
		const transitionedRunIdsSet = new Set(transitionedRunIds);
		eventWaitEntriesToInsert = eventWaitEntries.filter((entry) => transitionedRunIdsSet.has(entry.workflowRunId));
		stateTransitionEntriesToInsert = stateTransitionEntries.filter((entry) =>
			transitionedRunIdsSet.has(entry.workflowRunId)
		);
		outboxEntriesToInsert = outboxEntries.filter((entry) => transitionedRunIdsSet.has(entry.workflowRunId));
	}

	if (
		!isNonEmptyArray(eventWaitEntriesToInsert) ||
		!isNonEmptyArray(stateTransitionEntriesToInsert) ||
		!isNonEmptyArray(outboxEntriesToInsert)
	) {
		return [];
	}

	const incrementedRuns = await txRepos.workflowRun.bulkIncrementSignalSequence(
		asNonEmptyArray(
			outboxEntriesToInsert.map((entry) => ({
				namespaceId: entry.namespaceId as NamespaceId,
				id: entry.workflowRunId as WorkflowRunId,
			}))
		)
	);
	const incrementedRunById = new Map(incrementedRuns.map((run) => [run.id, run]));
	const sequenceStampedEventWaitEntries = eventWaitEntriesToInsert.map((entry) => {
		const incrementedRun = incrementedRunById.get(entry.workflowRunId);
		if (!incrementedRun) {
			throw new Error(`Run not found: ${entry.workflowRunId}`);
		}
		return { ...entry, signalSequence: incrementedRun.signalSequence };
	});

	await txRepos.eventOrWaitTimeout.insert(sequenceStampedEventWaitEntries);
	await txRepos.workflowRunOrTaskStateTransition.appendBatch(stateTransitionEntriesToInsert);
	await txRepos.workflowRunOutbox.createBatch(context, outboxEntriesToInsert);
	return outboxEntriesToInsert;
}
