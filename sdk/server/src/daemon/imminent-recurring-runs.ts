import { fireAndForget, streamChunks } from "@aikirun/lib/async";
import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import { asNonEmptyArray, chunkLazy, isNonEmptyArray, partitionArray } from "@aikirun/lib/collection/array";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { Publisher } from "@aikirun/types/infra/queue";
import type { TimerEntry, TimerPriorityQueue } from "@aikirun/types/infra/timer";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { Schedule, ScheduleOverlapPolicy } from "@aikirun/types/schedule";
import {
	NON_TERMINAL_WORKFLOW_RUN_STATUSES,
	type WorkflowRunId,
	type WorkflowRunStateCancelled,
	type WorkflowRunStateQueued,
} from "@aikirun/types/workflow/run";
import { ulid } from "ulidx";

import { publishOutboxEntries, type RepublishBackoff } from "./publish-pending-outbox-entries";
import type { PageProcessingConfig } from "../config/runtime";
import type { Repositories, TxRepositories } from "../infra/db/types";
import type { ScheduleOccurrenceUpdate } from "../infra/db/types/schedule";
import type { WorkflowRunRowInsert } from "../infra/db/types/workflow-run";
import type { WorkflowRunStateTransitionRowInsert } from "../infra/db/types/workflow-run-or-task-state-transition";
import type { WorkflowRunOutboxRowInsertPending } from "../infra/db/types/workflow-run-outbox";
import { addTimers } from "../infra/timer/add-timers";
import type { TimerPriorityQueues } from "../infra/timer/timer-priority-queues";
import type { Timer } from "../infra/timer/types";
import { createKeysetStreamCursorAdvancer } from "../lib/keyset-stream";
import { computeRank } from "../lib/rank";
import { runConcurrentlyInSpans } from "../lib/span-concurrency";
import type { DaemonContext } from "../middleware/context";
import { type CancelledRunMeta, cancelChildRuns } from "../service/cancel-child-runs";
import { deliverTerminalChildRunSignals, type TerminalChildRun } from "../service/deliver-terminal-child-run-signals";
import { discardStaleTasks } from "../service/discard-stale-tasks";
import { getDueOccurrences, getReferenceId, scheduleRowToDomain } from "../service/schedule-service";

export interface ProcessImminentRecurringRunsDeps {
	repos: Repositories;
	publisher?: Publisher;
	timerPriorityQueues?: TimerPriorityQueues;
}

export type DueSchedule = Schedule & {
	workflowId: string;
	namespaceId: NamespaceId;
	workflowRunInputHash: string;
	clientHasherApplied: boolean;
	clientCodecApplied: boolean;
	definitionInputCodecApplied: boolean;
};

const advanceScheduleCursor = createKeysetStreamCursorAdvancer<{ schedule: { id: string; nextRunAt: TimestampMs } }>({
	getOrder: (row) => row.schedule.nextRunAt,
	getId: (row) => row.schedule.id,
});

export async function processImminentRecurringRuns(
	context: DaemonContext,
	deps: ProcessImminentRecurringRunsDeps,
	config: PageProcessingConfig & {
		lookaheadWindowMs: number;
		overshootMs: number;
		maxOccurrencesCaughtUpPerSchedulePerPass: number;
		republishBackoff: RepublishBackoff;
	}
) {
	const {
		pageSize,
		lookaheadWindowMs,
		overshootMs,
		maxOccurrencesCaughtUpPerSchedulePerPass,
		republishBackoff,
		chunk,
	} = config;
	const dueBy = (Date.now() + (deps.timerPriorityQueues ? lookaheadWindowMs : 0)) as TimestampMs;

	for await (const rows of streamChunks(
		(cursor) => deps.repos.schedule.listDueSchedules(context, dueBy, pageSize, cursor),
		{
			advanceCursor: advanceScheduleCursor,
			until: (page) => page.length < pageSize,
		}
	)) {
		const schedules: DueSchedule[] = rows.map(({ schedule, workflow }) => ({
			...scheduleRowToDomain(schedule, workflow),
			workflowId: schedule.workflowId,
			namespaceId: schedule.namespaceId as NamespaceId,
			workflowRunInputHash: schedule.workflowRunInputHash,
		}));

		const now = Date.now();
		const { whenTrue: schedulesDueNow, whenFalse: schedulesDueSoon } = partitionArray(schedules, (schedule) => ({
			meetsCondition: schedule.nextRunAt <= now,
			item: schedule,
		}));

		if (isNonEmptyArray(schedulesDueNow)) {
			await queueRecurringRuns(context, deps, schedulesDueNow, republishBackoff, {
				maxOccurrencesCaughtUpPerSchedulePerPass,
				lookaheadWindowMs,
				overshootMs,
				chunk,
			});
		}

		const { timerPriorityQueues } = deps;
		if (timerPriorityQueues && isNonEmptyArray(schedulesDueSoon)) {
			const timers = asNonEmptyArray(
				schedulesDueSoon.map((schedule) => ({
					type: "recurring" as const,
					id: schedule.id,
					rank: computeRank({ dueAt: schedule.nextRunAt, priority: schedule.workflowRunOptions?.priority }),
				}))
			);
			await addTimers(timerPriorityQueues.schedules, { timers, overshootMs }, context.logger);
		}
	}
}

export async function queueRecurringRuns(
	context: DaemonContext,
	deps: ProcessImminentRecurringRunsDeps,
	schedules: NonEmptyArray<DueSchedule>,
	republishBackoff: RepublishBackoff,
	options: {
		maxOccurrencesCaughtUpPerSchedulePerPass: number;
		lookaheadWindowMs: number;
		overshootMs: number;
		chunk?: { size?: number; maxConcurrency?: number };
	}
) {
	const { size: chunkSize = schedules.length, maxConcurrency } = options.chunk ?? {};
	const { maxOccurrencesCaughtUpPerSchedulePerPass, lookaheadWindowMs, overshootMs } = options;
	const now = Date.now();

	await runConcurrentlyInSpans(
		context,
		chunkLazy(schedules, chunkSize),
		(chunk, spanCtx) =>
			processChunk(spanCtx, deps, {
				schedules: chunk,
				now,
				maxOccurrencesCaughtUpPerSchedulePerPass,
				lookaheadWindowMs,
				overshootMs,
				republishBackoff,
			}),
		maxConcurrency ? { concurrency: maxConcurrency } : undefined
	);
}

async function processChunk(
	context: DaemonContext,
	deps: ProcessImminentRecurringRunsDeps,
	params: {
		schedules: NonEmptyArray<DueSchedule>;
		now: number;
		maxOccurrencesCaughtUpPerSchedulePerPass: number;
		lookaheadWindowMs: number;
		overshootMs: number;
		republishBackoff: RepublishBackoff;
	}
) {
	const { schedules, now, maxOccurrencesCaughtUpPerSchedulePerPass, lookaheadWindowMs, overshootMs, republishBackoff } =
		params;

	const allowSchedules: DueSchedule[] = [];
	const skipSchedules: DueSchedule[] = [];
	const cancelPreviousSchedules: DueSchedule[] = [];

	for (const schedule of schedules) {
		const overlapPolicy: ScheduleOverlapPolicy = schedule.spec.overlapPolicy ?? "skip";
		if (overlapPolicy === "allow") {
			allowSchedules.push(schedule);
		} else if (overlapPolicy === "skip") {
			skipSchedules.push(schedule);
		} else {
			overlapPolicy satisfies "cancel_previous";
			cancelPreviousSchedules.push(schedule);
		}
	}

	const results = await Promise.allSettled([
		isNonEmptyArray(allowSchedules)
			? processOverlapAllowSchedules(context, deps, {
					schedules: allowSchedules,
					now,
					maxOccurrencesCaughtUpPerSchedulePerPass,
					lookaheadWindowMs,
					overshootMs,
					republishBackoff,
				})
			: undefined,
		isNonEmptyArray(skipSchedules)
			? processOverlapSkipSchedules(context, deps, {
					schedules: skipSchedules,
					now,
					maxOccurrencesCaughtUpPerSchedulePerPass,
					lookaheadWindowMs,
					overshootMs,
					republishBackoff,
				})
			: undefined,
		isNonEmptyArray(cancelPreviousSchedules)
			? processOverlapCancelPreviousSchedules(context, deps, {
					schedules: cancelPreviousSchedules,
					now,
					maxOccurrencesCaughtUpPerSchedulePerPass,
					lookaheadWindowMs,
					overshootMs,
					republishBackoff,
				})
			: undefined,
	]);

	for (const result of results) {
		if (result.status === "rejected") {
			context.logger.warn("Failed to process recurring schedules batch, will retry", { err: result.reason });
		}
	}
}

async function processOverlapAllowSchedules(
	context: DaemonContext,
	{ repos, publisher, timerPriorityQueues }: ProcessImminentRecurringRunsDeps,
	params: {
		schedules: NonEmptyArray<DueSchedule>;
		now: number;
		maxOccurrencesCaughtUpPerSchedulePerPass: number;
		lookaheadWindowMs: number;
		overshootMs: number;
		republishBackoff: RepublishBackoff;
	}
) {
	const { schedules, now, maxOccurrencesCaughtUpPerSchedulePerPass, lookaheadWindowMs, overshootMs, republishBackoff } =
		params;

	const timersDueSoon: TimerEntry[] = [];
	const workflowRunEntries: WorkflowRunRowInsert[] = [];
	const stateTransitionEntries: WorkflowRunStateTransitionRowInsert[] = [];
	const outboxEntries: WorkflowRunOutboxRowInsertPending[] = [];
	const scheduleUpdates: ScheduleOccurrenceUpdate[] = [];

	for (const schedule of schedules) {
		const due = getDueOccurrences({ schedule, now, maxOccurrences: maxOccurrencesCaughtUpPerSchedulePerPass });
		if (!due) {
			continue;
		}
		if (due.nextRunAt <= now) {
			context.logger.debug("Schedule reached the occurrence cap, the rest stays due", {
				"aiki.scheduleId": schedule.id,
				"aiki.count": due.occurrences.length,
			});
		}
		if (timerPriorityQueues && due.nextRunAt <= now + lookaheadWindowMs) {
			timersDueSoon.push({
				type: "recurring",
				id: schedule.id,
				rank: computeRank({ dueAt: due.nextRunAt, priority: schedule.workflowRunOptions?.priority }),
			});
		}

		for (const occurrence of due.occurrences) {
			const runId = ulid() as WorkflowRunId;
			const stateTransitionId = ulid();
			const referenceId = getReferenceId(schedule.id, occurrence);

			workflowRunEntries.push({
				id: runId,
				namespaceId: schedule.namespaceId,
				workflowId: schedule.workflowId,
				scheduleId: schedule.id,
				status: "queued",
				clientHasherApplied: schedule.clientHasherApplied,
				clientCodecApplied: schedule.clientCodecApplied,
				definitionInputCodecApplied: schedule.definitionInputCodecApplied,
				input: schedule.workflowRunInput,
				inputHash: schedule.workflowRunInputHash,
				options: schedule.workflowRunOptions,
				referenceId,
				latestStateTransitionId: stateTransitionId,
			});
			stateTransitionEntries.push({
				id: stateTransitionId,
				workflowRunId: runId,
				type: "workflow_run",
				attempt: 1,
				revision: 0,
				state: { status: "queued", reason: "new" } satisfies WorkflowRunStateQueued,
			});
			const rank = computeRank({ dueAt: occurrence, priority: schedule.workflowRunOptions?.priority });
			outboxEntries.push({
				id: ulid(),
				namespaceId: schedule.namespaceId,
				workflowRunId: runId,
				workflowSource: schedule.workflowSource,
				workflowName: schedule.workflowName,
				workflowVersionId: schedule.workflowVersionId,
				rank,
				nextPublishAttemptRank: rank,
				pool: schedule.workflowRunOptions?.pool ?? null,
				status: "pending",
			});
		}

		// biome-ignore lint/style/noNonNullAssertion: isNonEmptyArray guarantees at least one element
		const lastOccurrence = due.occurrences.at(-1)!;
		scheduleUpdates.push({
			filter: { id: schedule.id, nextRunAt: schedule.nextRunAt as TimestampMs },
			update: {
				lastOccurrence: lastOccurrence as TimestampMs,
				nextRunAt: due.nextRunAt as TimestampMs,
			},
		});
	}

	if (
		!isNonEmptyArray(workflowRunEntries) ||
		!isNonEmptyArray(stateTransitionEntries) ||
		!isNonEmptyArray(outboxEntries) ||
		!isNonEmptyArray(scheduleUpdates)
	) {
		return;
	}

	await repos.transaction(async (txRepos) => {
		await insertRecurringRunsInTx(
			context,
			{ workflowRunEntries, stateTransitionEntries, scheduleUpdates, outboxEntries },
			txRepos
		);
		if (timerPriorityQueues && isNonEmptyArray(timersDueSoon)) {
			txRepos.onCommit(() => queueTimers(context, timerPriorityQueues.schedules, timersDueSoon, overshootMs));
		}
	});

	if (publisher) {
		await publishOutboxEntries(context, repos, publisher, outboxEntries, republishBackoff);
	}
}

async function insertRecurringRunsInTx(
	context: DaemonContext,
	entries: {
		workflowRunEntries: NonEmptyArray<WorkflowRunRowInsert>;
		stateTransitionEntries: NonEmptyArray<WorkflowRunStateTransitionRowInsert>;
		scheduleUpdates: NonEmptyArray<ScheduleOccurrenceUpdate>;
		outboxEntries: NonEmptyArray<WorkflowRunOutboxRowInsertPending>;
	},
	txRepos: TxRepositories
): Promise<void> {
	await txRepos.workflowRun.insert(entries.workflowRunEntries);
	await txRepos.workflowRunOrTaskStateTransition.appendBatch(entries.stateTransitionEntries);
	await txRepos.schedule.bulkUpdateOccurrence(context, entries.scheduleUpdates);
	await txRepos.workflowRunOutbox.createBatch(context, entries.outboxEntries);
}

async function processOverlapSkipSchedules(
	context: DaemonContext,
	{ repos, publisher, timerPriorityQueues }: ProcessImminentRecurringRunsDeps,
	params: {
		schedules: NonEmptyArray<DueSchedule>;
		now: number;
		maxOccurrencesCaughtUpPerSchedulePerPass: number;
		lookaheadWindowMs: number;
		overshootMs: number;
		republishBackoff: RepublishBackoff;
	}
) {
	const { schedules, now, maxOccurrencesCaughtUpPerSchedulePerPass, lookaheadWindowMs, overshootMs, republishBackoff } =
		params;
	const { activeRunByScheduleId } = await fetchActiveRunsBySchedule(repos, schedules);

	const timersDueSoon: TimerEntry[] = [];
	const workflowRunEntries: WorkflowRunRowInsert[] = [];
	const stateTransitionEntries: WorkflowRunStateTransitionRowInsert[] = [];
	const outboxEntries: WorkflowRunOutboxRowInsertPending[] = [];
	const scheduleUpdates: ScheduleOccurrenceUpdate[] = [];

	for (const schedule of schedules) {
		const due = getDueOccurrences({ schedule, now, maxOccurrences: maxOccurrencesCaughtUpPerSchedulePerPass });
		if (!due) {
			continue;
		}
		const occurrence = due.occurrences[0];
		if (timerPriorityQueues && due.nextRunAt <= now + lookaheadWindowMs) {
			timersDueSoon.push({
				type: "recurring",
				id: schedule.id,
				rank: computeRank({ dueAt: due.nextRunAt, priority: schedule.workflowRunOptions?.priority }),
			});
		}

		if (activeRunByScheduleId.has(schedule.id)) {
			scheduleUpdates.push({
				filter: { id: schedule.id, nextRunAt: schedule.nextRunAt as TimestampMs },
				update: { nextRunAt: due.nextRunAt as TimestampMs },
			});
			continue;
		}

		const runId = ulid() as WorkflowRunId;
		const stateTransitionId = ulid();
		const referenceId = getReferenceId(schedule.id, occurrence);

		workflowRunEntries.push({
			id: runId,
			namespaceId: schedule.namespaceId,
			workflowId: schedule.workflowId,
			scheduleId: schedule.id,
			status: "queued",
			clientHasherApplied: schedule.clientHasherApplied,
			clientCodecApplied: schedule.clientCodecApplied,
			definitionInputCodecApplied: schedule.definitionInputCodecApplied,
			input: schedule.workflowRunInput,
			inputHash: schedule.workflowRunInputHash,
			options: schedule.workflowRunOptions,
			referenceId,
			latestStateTransitionId: stateTransitionId,
		});
		stateTransitionEntries.push({
			id: stateTransitionId,
			workflowRunId: runId,
			type: "workflow_run",
			attempt: 1,
			revision: 0,
			state: { status: "queued", reason: "new" } satisfies WorkflowRunStateQueued,
		});
		const rank = computeRank({ dueAt: occurrence, priority: schedule.workflowRunOptions?.priority });
		outboxEntries.push({
			id: ulid(),
			namespaceId: schedule.namespaceId,
			workflowRunId: runId,
			workflowSource: schedule.workflowSource,
			workflowName: schedule.workflowName,
			workflowVersionId: schedule.workflowVersionId,
			rank,
			nextPublishAttemptRank: rank,
			pool: schedule.workflowRunOptions?.pool ?? null,
			status: "pending",
		});
		scheduleUpdates.push({
			filter: { id: schedule.id, nextRunAt: schedule.nextRunAt as TimestampMs },
			update: {
				lastOccurrence: occurrence as TimestampMs,
				nextRunAt: due.nextRunAt as TimestampMs,
			},
		});
	}

	if (!isNonEmptyArray(scheduleUpdates)) {
		return;
	}

	const insertedOutboxEntries = await repos.transaction(async (txRepos) => {
		const inserted = await insertRunsAndAdvanceSchedulesInTx(
			context,
			{ workflowRunEntries, stateTransitionEntries, scheduleUpdates, outboxEntries },
			txRepos
		);
		if (timerPriorityQueues && isNonEmptyArray(timersDueSoon)) {
			txRepos.onCommit(() => queueTimers(context, timerPriorityQueues.schedules, timersDueSoon, overshootMs));
		}
		return inserted;
	});

	if (publisher && isNonEmptyArray(insertedOutboxEntries)) {
		await publishOutboxEntries(context, repos, publisher, insertedOutboxEntries, republishBackoff);
	}
}

async function insertRunsAndAdvanceSchedulesInTx(
	context: DaemonContext,
	entries: {
		workflowRunEntries: WorkflowRunRowInsert[];
		stateTransitionEntries: WorkflowRunStateTransitionRowInsert[];
		scheduleUpdates: NonEmptyArray<ScheduleOccurrenceUpdate>;
		outboxEntries: WorkflowRunOutboxRowInsertPending[];
	},
	txRepos: TxRepositories
): Promise<WorkflowRunOutboxRowInsertPending[]> {
	const { workflowRunEntries, stateTransitionEntries, scheduleUpdates, outboxEntries } = entries;
	if (isNonEmptyArray(workflowRunEntries) && isNonEmptyArray(stateTransitionEntries)) {
		await txRepos.workflowRun.insert(workflowRunEntries);
		await txRepos.workflowRunOrTaskStateTransition.appendBatch(stateTransitionEntries);
	}
	await txRepos.schedule.bulkUpdateOccurrence(context, scheduleUpdates);
	if (!isNonEmptyArray(outboxEntries)) {
		return [];
	}
	await txRepos.workflowRunOutbox.createBatch(context, outboxEntries);
	return outboxEntries;
}

async function processOverlapCancelPreviousSchedules(
	context: DaemonContext,
	deps: ProcessImminentRecurringRunsDeps,
	params: {
		schedules: NonEmptyArray<DueSchedule>;
		now: number;
		maxOccurrencesCaughtUpPerSchedulePerPass: number;
		lookaheadWindowMs: number;
		overshootMs: number;
		republishBackoff: RepublishBackoff;
	}
) {
	const { repos, timerPriorityQueues, publisher } = deps;
	const { schedules, now, maxOccurrencesCaughtUpPerSchedulePerPass, lookaheadWindowMs, overshootMs, republishBackoff } =
		params;

	const { activeRunByScheduleId } = await fetchActiveRunsBySchedule(repos, schedules);

	const runIdsToCancel: string[] = [];
	const runsToCancel: Array<{
		id: string;
		attempts: number;
		namespaceId: NamespaceId;
		pool?: string;
		priority?: number;
	}> = [];

	const scheduleTimersDueSoon: TimerEntry[] = [];
	const newWorkflowRunEntries: WorkflowRunRowInsert[] = [];
	const newRunStateTransitionEntries: WorkflowRunStateTransitionRowInsert[] = [];
	const newOutboxEntries: WorkflowRunOutboxRowInsertPending[] = [];
	const scheduleUpdates: ScheduleOccurrenceUpdate[] = [];

	for (const schedule of schedules) {
		const due = getDueOccurrences({ schedule, now, maxOccurrences: maxOccurrencesCaughtUpPerSchedulePerPass });
		if (!due) {
			continue;
		}
		const occurrence = due.occurrences[0];
		if (timerPriorityQueues && due.nextRunAt <= now + lookaheadWindowMs) {
			scheduleTimersDueSoon.push({
				type: "recurring",
				id: schedule.id,
				rank: computeRank({ dueAt: due.nextRunAt, priority: schedule.workflowRunOptions?.priority }),
			});
		}

		const activeRun = activeRunByScheduleId.get(schedule.id);
		if (activeRun) {
			runIdsToCancel.push(activeRun.id);
			runsToCancel.push({
				...activeRun,
				namespaceId: schedule.namespaceId,
			});
		}

		const runId = ulid() as WorkflowRunId;
		const stateTransitionId = ulid();
		const referenceId = getReferenceId(schedule.id, occurrence);

		newWorkflowRunEntries.push({
			id: runId,
			namespaceId: schedule.namespaceId,
			workflowId: schedule.workflowId,
			scheduleId: schedule.id,
			status: "queued",
			clientHasherApplied: schedule.clientHasherApplied,
			clientCodecApplied: schedule.clientCodecApplied,
			definitionInputCodecApplied: schedule.definitionInputCodecApplied,
			input: schedule.workflowRunInput,
			inputHash: schedule.workflowRunInputHash,
			options: schedule.workflowRunOptions,
			referenceId,
			latestStateTransitionId: stateTransitionId,
		});
		newRunStateTransitionEntries.push({
			id: stateTransitionId,
			workflowRunId: runId,
			type: "workflow_run",
			attempt: 1,
			revision: 0,
			state: { status: "queued", reason: "new" } satisfies WorkflowRunStateQueued,
		});
		const rank = computeRank({ dueAt: occurrence, priority: schedule.workflowRunOptions?.priority });
		newOutboxEntries.push({
			id: ulid(),
			namespaceId: schedule.namespaceId,
			workflowRunId: runId,
			workflowSource: schedule.workflowSource,
			workflowName: schedule.workflowName,
			workflowVersionId: schedule.workflowVersionId,
			rank,
			nextPublishAttemptRank: rank,
			pool: schedule.workflowRunOptions?.pool ?? null,
			status: "pending",
		});
		scheduleUpdates.push({
			filter: { id: schedule.id, nextRunAt: schedule.nextRunAt as TimestampMs },
			update: {
				lastOccurrence: occurrence as TimestampMs,
				nextRunAt: due.nextRunAt as TimestampMs,
			},
		});
	}

	if (
		!isNonEmptyArray(newWorkflowRunEntries) ||
		!isNonEmptyArray(newRunStateTransitionEntries) ||
		!isNonEmptyArray(scheduleUpdates)
	) {
		return;
	}

	const insertedOutboxEntries = await repos.transaction(async (txRepos) => {
		const { outboxEntries, scheduledRunTimers } = await cancelPreviousAndInsertRunsInTx(
			context,
			now as TimestampMs,
			{
				runIdsToCancel,
				runsToCancel,
				newWorkflowRunEntries,
				newRunStateTransitionEntries,
				scheduleUpdates,
				newOutboxEntries,
			},
			txRepos
		);
		const runTimersDueNow: TimerEntry[] = [];
		for (const { type, id, dueAt, priority } of scheduledRunTimers) {
			runTimersDueNow.push({ type, id, rank: computeRank({ dueAt, priority }) });
		}
		if (timerPriorityQueues && isNonEmptyArray(scheduleTimersDueSoon)) {
			txRepos.onCommit(() => queueTimers(context, timerPriorityQueues.schedules, scheduleTimersDueSoon, overshootMs));
		}
		if (timerPriorityQueues && isNonEmptyArray(runTimersDueNow)) {
			txRepos.onCommit(() => queueTimers(context, timerPriorityQueues.runs, runTimersDueNow, overshootMs));
		}
		return outboxEntries;
	});

	if (publisher && isNonEmptyArray(insertedOutboxEntries)) {
		await publishOutboxEntries(context, repos, publisher, insertedOutboxEntries, republishBackoff);
	}
}

async function cancelPreviousAndInsertRunsInTx(
	context: DaemonContext,
	now: TimestampMs,
	entries: {
		runIdsToCancel: string[];
		runsToCancel: Array<{ id: string; attempts: number; namespaceId: NamespaceId; pool?: string; priority?: number }>;
		newWorkflowRunEntries: NonEmptyArray<WorkflowRunRowInsert>;
		newRunStateTransitionEntries: NonEmptyArray<WorkflowRunStateTransitionRowInsert>;
		scheduleUpdates: NonEmptyArray<ScheduleOccurrenceUpdate>;
		newOutboxEntries: WorkflowRunOutboxRowInsertPending[];
	},
	txRepos: TxRepositories
): Promise<{ outboxEntries: WorkflowRunOutboxRowInsertPending[]; scheduledRunTimers: Timer[] }> {
	const {
		runIdsToCancel,
		runsToCancel,
		newWorkflowRunEntries,
		newRunStateTransitionEntries,
		scheduleUpdates,
		newOutboxEntries,
	} = entries;
	// To escape the race condition that might arise when a concurrent actor moves the runId to non cancellable state,
	// we should only insert cancellation state transitions if the cancellation occurred, otherwise, we'll have dangling transitions

	// Step 1: Cancel active runs (without setting latestStateTransitionId)
	const cancelledRuns = isNonEmptyArray(runIdsToCancel)
		? await txRepos.workflowRun.bulkTransitionToCancelled(context, runIdsToCancel)
		: [];
	const cancelledRunById = new Map(cancelledRuns.map((run) => [run.id, run]));

	// Step 2: Discard in-flight tasks and outbox entries for the cancelled runs, then insert
	// cancel state transitions only for actually cancelled runs and set latestStateTransitionId
	const scheduledRunTimers: Timer[] = [];
	if (cancelledRunById.size) {
		const cancelledRunIds = asNonEmptyArray(Array.from(cancelledRunById.keys()));
		await discardStaleTasks(asNonEmptyArray(cancelledRuns), ["running", "awaiting_retry"], txRepos);
		await txRepos.sleep.bulkCancelByWorkflowRunIds(cancelledRunIds, now);
		await txRepos.workflowRunOutbox.deleteByWorkflowRunIds(cancelledRunIds);

		const cancelStateTransitionEntries: WorkflowRunStateTransitionRowInsert[] = [];
		const cancelledRunStateTransitionIdUpdates: {
			filter: { namespaceId: NamespaceId; id: string };
			update: { stateTransitionId: string };
		}[] = [];
		const cancelledRunsMeta: CancelledRunMeta[] = [];
		const cancelledRunsHavingParent: TerminalChildRun[] = [];

		for (const run of runsToCancel) {
			const cancelledRun = cancelledRunById.get(run.id);
			if (!cancelledRun) {
				continue;
			}

			const stateTransitionId = ulid();
			cancelStateTransitionEntries.push({
				id: stateTransitionId,
				workflowRunId: run.id,
				type: "workflow_run",
				attempt: run.attempts,
				revision: cancelledRun.revision,
				state: { status: "cancelled", explanation: "Schedule overlap policy" } satisfies WorkflowRunStateCancelled,
			});
			cancelledRunStateTransitionIdUpdates.push({
				filter: { namespaceId: run.namespaceId, id: run.id },
				update: { stateTransitionId },
			});
			cancelledRunsMeta.push({ namespaceId: run.namespaceId, id: run.id, pool: run.pool, priority: run.priority });

			if (cancelledRun.parentWorkflowRunId !== null) {
				cancelledRunsHavingParent.push({
					namespaceId: run.namespaceId,
					id: run.id,
					latestStateTransitionId: stateTransitionId,
					parentWorkflowRunId: cancelledRun.parentWorkflowRunId,
					status: "cancelled",
				});
			}
		}

		if (isNonEmptyArray(cancelStateTransitionEntries) && isNonEmptyArray(cancelledRunStateTransitionIdUpdates)) {
			await txRepos.workflowRunOrTaskStateTransition.appendBatch(cancelStateTransitionEntries);
			await txRepos.workflowRun.bulkSetLatestStateTransitionId(cancelledRunStateTransitionIdUpdates);
		}
		if (isNonEmptyArray(cancelledRunsHavingParent)) {
			const parentWakeTimers = await deliverTerminalChildRunSignals(
				cancelledRunsHavingParent,
				now,
				txRepos,
				context.logger
			);
			for (const timer of parentWakeTimers) {
				scheduledRunTimers.push(timer);
			}
		}
		if (isNonEmptyArray(cancelledRunsMeta)) {
			const childCancellationTimers = await cancelChildRuns(cancelledRunsMeta, txRepos, context.logger);
			for (const timer of childCancellationTimers) {
				scheduledRunTimers.push(timer);
			}
		}
	}

	// Step 3: Create new workflow runs, their state transitions, and outbox entries
	await txRepos.workflowRun.insert(newWorkflowRunEntries);
	await txRepos.workflowRunOrTaskStateTransition.appendBatch(newRunStateTransitionEntries);
	await txRepos.schedule.bulkUpdateOccurrence(context, scheduleUpdates);
	if (!isNonEmptyArray(newOutboxEntries)) {
		return { outboxEntries: [], scheduledRunTimers };
	}
	await txRepos.workflowRunOutbox.createBatch(context, newOutboxEntries);
	return { outboxEntries: newOutboxEntries, scheduledRunTimers };
}

async function fetchActiveRunsBySchedule(repos: Repositories, schedules: NonEmptyArray<DueSchedule>) {
	const workflowAndReferenceIdPairs: { namespaceId: NamespaceId; workflowId: string; referenceId: string }[] = [];
	const scheduleByWorkflowAndReferenceId = new Map<string, Map<string, DueSchedule>>();

	for (const schedule of schedules) {
		if (schedule.lastOccurrence === undefined) {
			continue;
		}
		const referenceId = getReferenceId(schedule.id, schedule.lastOccurrence);
		workflowAndReferenceIdPairs.push({
			namespaceId: schedule.namespaceId,
			workflowId: schedule.workflowId,
			referenceId,
		});

		let scheduleByReferenceId = scheduleByWorkflowAndReferenceId.get(schedule.workflowId);
		if (!scheduleByReferenceId) {
			scheduleByReferenceId = new Map();
			scheduleByWorkflowAndReferenceId.set(schedule.workflowId, scheduleByReferenceId);
		}
		scheduleByReferenceId.set(referenceId, schedule);
	}

	const activeRunByScheduleId = new Map<string, { id: string; attempts: number; pool?: string; priority?: number }>();

	if (isNonEmptyArray(workflowAndReferenceIdPairs) && isNonEmptyArray(NON_TERMINAL_WORKFLOW_RUN_STATUSES)) {
		const activeRuns = await repos.workflowRun.listByWorkflowAndReferenceIdPairs({
			pairs: workflowAndReferenceIdPairs,
			status: NON_TERMINAL_WORKFLOW_RUN_STATUSES,
		});

		for (const run of activeRuns) {
			if (run.referenceId) {
				const schedule = scheduleByWorkflowAndReferenceId.get(run.workflowId)?.get(run.referenceId);
				if (schedule) {
					activeRunByScheduleId.set(schedule.id, {
						id: run.id,
						attempts: run.attempts,
						pool: run.options?.pool,
						priority: run.options?.priority,
					});
				}
			}
		}
	}

	return { activeRunByScheduleId };
}

function queueTimers(
	context: DaemonContext,
	timerPriorityQueue: TimerPriorityQueue,
	timers: NonEmptyArray<TimerEntry>,
	overshootMs: number
): void {
	fireAndForget(addTimers(timerPriorityQueue, { timers, overshootMs }, context.logger), (err) =>
		context.logger.debug("Failed to add timers to priority queue", { err, "aiki.count": timers.length })
	);
}
