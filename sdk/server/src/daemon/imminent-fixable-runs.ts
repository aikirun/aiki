import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import { asNonEmptyArray, chunkLazy, isNonEmptyArray } from "@aikirun/lib/collection/array";
import type { SerializableError } from "@aikirun/lib/serializable";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { Publisher } from "@aikirun/types/infra/queue";
import type { TimerPriorityQueue } from "@aikirun/types/infra/timer";
import type { WorkflowRunState, WorkflowRunStateQueued } from "@aikirun/types/workflow/run";
import { ulid } from "ulidx";

import { publishOutboxEntries, type RepublishBackoff } from "./publish-pending-outbox-entries";
import type { PageProcessingConfig } from "../config/runtime";
import type { Repositories, TxRepositories } from "../infra/db/types";
import type { WorkflowRow } from "../infra/db/types/workflow";
import type { WorkflowRunMeta } from "../infra/db/types/workflow-run";
import type { WorkflowRunStateTransitionRowInsert } from "../infra/db/types/workflow-run-or-task-state-transition";
import type { WorkflowRunOutboxRowInsertPending } from "../infra/db/types/workflow-run-outbox";
import { addTimers } from "../infra/timer/add-timers";
import type { Ranked } from "../lib/rank";
import { runConcurrentlyInSpans } from "../lib/span-concurrency";
import { streamTimers } from "../lib/timer-stream";
import type { DaemonContext } from "../middleware/context";
import { stallRunsInTx } from "../service/stall-runs";

export interface ProcessImminentFixableRunsDeps {
	repos: Repositories;
	publisher?: Publisher;
	timerPriorityQueue?: TimerPriorityQueue;
}

export async function processImminentFixableRuns(
	context: DaemonContext,
	{ repos, publisher, timerPriorityQueue }: ProcessImminentFixableRunsDeps,
	config: PageProcessingConfig & {
		lookaheadWindowMs: number;
		overshootMs: number;
		republishBackoff: RepublishBackoff;
		maxAgeMs: number;
	}
) {
	const { pageSize, lookaheadWindowMs, overshootMs, republishBackoff, maxAgeMs, chunk } = config;
	const dueBy = (Date.now() + (timerPriorityQueue ? lookaheadWindowMs : 0)) as TimestampMs;

	for await (const { dueNow: runsDueNow, dueSoon: runsDueSoon } of streamTimers(
		(cursor) => repos.workflowRun.listFixableRuns(context, dueBy, pageSize, cursor),
		{ until: (page) => page.length < pageSize }
	)) {
		if (isNonEmptyArray(runsDueNow)) {
			await recheckOrStallRuns(context, repos, publisher, republishBackoff, runsDueNow, { maxAgeMs, chunk });
		}

		if (timerPriorityQueue && isNonEmptyArray(runsDueSoon)) {
			const timers = asNonEmptyArray(
				runsDueSoon.map((run) => ({ type: "recheck" as const, id: run.id, rank: run.rank }))
			);
			await addTimers(timerPriorityQueue, { timers, overshootMs }, context.logger);
		}
	}
}

export async function recheckOrStallRuns(
	context: DaemonContext,
	repos: Repositories,
	publisher: Publisher | undefined,
	republishBackoff: RepublishBackoff,
	runs: NonEmptyArray<Ranked<WorkflowRunMeta & { startedAwaitingFixAt: TimestampMs | null }>>,
	options: { maxAgeMs: number; chunk?: { size?: number; maxConcurrency?: number } }
) {
	const { maxAgeMs, chunk } = options;
	const now = Date.now();

	const runsToRecheck: Ranked<WorkflowRunMeta>[] = [];
	const runsToStall: WorkflowRunMeta[] = [];
	for (const run of runs) {
		if (run.startedAwaitingFixAt === null) {
			context.logger.error("Run in awaiting_fix has no startedAwaitingFixAt, skipping it", { "aiki.runId": run.id });
			continue;
		}
		if (now - run.startedAwaitingFixAt >= maxAgeMs) {
			runsToStall.push(run);
		} else {
			runsToRecheck.push(run);
		}
	}

	if (isNonEmptyArray(runsToRecheck)) {
		await recheckRuns(context, repos, publisher, republishBackoff, runsToRecheck, { chunk });
	}
	if (isNonEmptyArray(runsToStall)) {
		await stallRuns(context, repos, runsToStall, { chunk });
	}
}

async function recheckRuns(
	context: DaemonContext,
	repos: Repositories,
	publisher: Publisher | undefined,
	republishBackoff: RepublishBackoff,
	runs: NonEmptyArray<Ranked<WorkflowRunMeta>>,
	options?: { chunk?: { size?: number; maxConcurrency?: number } }
) {
	const { size: chunkSize = runs.length, maxConcurrency } = options?.chunk ?? {};

	const workflowIds = asNonEmptyArray(Array.from(new Set(runs.map((run) => run.workflowId))));
	const workflows = await repos.workflow.getByIds(context, workflowIds);
	const workflowById = new Map(workflows.map((workflow) => [workflow.id, workflow]));

	await runConcurrentlyInSpans(
		context,
		chunkLazy(runs, chunkSize),
		async (chunk, spanCtx) => {
			try {
				await recheckChunk(spanCtx, repos, publisher, republishBackoff, chunk, workflowById);
			} catch (err) {
				spanCtx.logger.warn("Failed to queue runs for a recheck, will retry", {
					err,
					"aiki.chunkSize": chunk.length,
				});
			}
		},
		maxConcurrency ? { concurrency: maxConcurrency } : undefined
	);
}

async function recheckChunk(
	context: DaemonContext,
	repos: Repositories,
	publisher: Publisher | undefined,
	republishBackoff: RepublishBackoff,
	runs: NonEmptyArray<Ranked<WorkflowRunMeta>>,
	workflowById: Map<string, WorkflowRow>
): Promise<void> {
	const stateTransitionEntries: WorkflowRunStateTransitionRowInsert[] = [];
	const workflowRunUpdates: Array<{ filter: { id: string; revision: number }; update: { stateTransitionId: string } }> =
		[];
	const outboxEntries: WorkflowRunOutboxRowInsertPending[] = [];

	for (const run of runs) {
		const workflow = workflowById.get(run.workflowId);
		if (!workflow) {
			continue;
		}

		const stateTransitionId = ulid();
		const state: WorkflowRunStateQueued = { status: "queued", reason: "recheck" };
		stateTransitionEntries.push({
			id: stateTransitionId,
			workflowRunId: run.id,
			type: "workflow_run",
			attempt: run.attempts,
			revision: run.revision + 1,
			state,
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
			status: "pending",
			rank: run.rank,
			nextPublishAttemptRank: run.rank,
		});
	}

	if (!isNonEmptyArray(workflowRunUpdates)) {
		return;
	}

	const insertedOutboxEntries = await repos.transaction(async (txRepos) =>
		transitionToQueuedInTx(context, { workflowRunUpdates, stateTransitionEntries, outboxEntries }, txRepos)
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
		stateTransitionEntries: WorkflowRunStateTransitionRowInsert[];
		outboxEntries: WorkflowRunOutboxRowInsertPending[];
	},
	txRepos: TxRepositories
): Promise<WorkflowRunOutboxRowInsertPending[]> {
	const { workflowRunUpdates, stateTransitionEntries, outboxEntries } = entries;
	const transitionedRuns = await txRepos.workflowRun.bulkTransitionToQueued(
		context,
		"awaiting_fix",
		workflowRunUpdates
	);
	if (!isNonEmptyArray(transitionedRuns)) {
		return [];
	}

	let stateTransitionEntriesToInsert = stateTransitionEntries;
	let outboxEntriesToInsert = outboxEntries;
	if (transitionedRuns.length !== stateTransitionEntries.length) {
		const transitionedRunIdsSet = new Set(transitionedRuns.map((run) => run.id));
		stateTransitionEntriesToInsert = stateTransitionEntries.filter((entry) =>
			transitionedRunIdsSet.has(entry.workflowRunId)
		);
		outboxEntriesToInsert = outboxEntries.filter((entry) => transitionedRunIdsSet.has(entry.workflowRunId));
	}

	if (!isNonEmptyArray(stateTransitionEntriesToInsert) || !isNonEmptyArray(outboxEntriesToInsert)) {
		return [];
	}

	await txRepos.workflowRunOrTaskStateTransition.appendBatch(stateTransitionEntriesToInsert);
	await txRepos.workflowRunOutbox.createBatch(context, outboxEntriesToInsert);
	return outboxEntriesToInsert;
}

async function stallRuns(
	context: DaemonContext,
	repos: Repositories,
	runs: NonEmptyArray<WorkflowRunMeta>,
	options?: { chunk?: { size?: number; maxConcurrency?: number } }
) {
	const { size: chunkSize = runs.length, maxConcurrency } = options?.chunk ?? {};

	await runConcurrentlyInSpans(
		context,
		chunkLazy(runs, chunkSize),
		async (chunk, spanCtx) => {
			try {
				await stallChunk(spanCtx, repos, chunk);
			} catch (err) {
				spanCtx.logger.warn("Failed to stall runs awaiting a fix, will retry", {
					err,
					"aiki.chunkSize": chunk.length,
				});
			}
		},
		maxConcurrency ? { concurrency: maxConcurrency } : undefined
	);
}

async function stallChunk(
	context: DaemonContext,
	repos: Repositories,
	runs: NonEmptyArray<WorkflowRunMeta>
): Promise<void> {
	const stateTransitions = await repos.workflowRunOrTaskStateTransition.getByIds(
		asNonEmptyArray(runs.map((run) => run.latestStateTransitionId))
	);
	const stateTransitionById = new Map(stateTransitions.map((transition) => [transition.id, transition]));

	const runsToStall: { id: string; revision: number; error: SerializableError }[] = [];
	for (const run of runs) {
		const transition = stateTransitionById.get(run.latestStateTransitionId);
		if (!transition) {
			continue;
		}
		const fromState = transition.state as WorkflowRunState;
		if (fromState.status !== "awaiting_fix") {
			continue;
		}
		runsToStall.push({ id: run.id, revision: run.revision, error: fromState.error });
	}

	if (!isNonEmptyArray(runsToStall)) {
		return;
	}

	const stalledRunIds = await repos.transaction(async (txRepos) =>
		stallRunsInTx(context, { reason: "awaiting_fix_aged_out", runs: runsToStall }, txRepos)
	);
	if (isNonEmptyArray(stalledRunIds)) {
		context.logger.info("Stalled runs that aged out awaiting a fix", { "aiki.count": stalledRunIds.length });
	}
}
