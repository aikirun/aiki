import { groupBy, isNonEmptyArray, type NonEmptyArray } from "@aikirun/lib/collection/array";
import type { ConfigProvider } from "@aikirun/lib/config";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { Publisher } from "@aikirun/types/infra/queue";
import type { DueTimer, TimerType } from "@aikirun/types/infra/timer";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { TimedWorkflowRunStatus } from "@aikirun/types/workflow/run";

import { queueChildRunWaitTimedOutRuns } from "./imminent-child-run-wait-timed-out-runs";
import { queueEventWaitTimedOutRuns } from "./imminent-event-wait-timed-out-runs";
import { recheckOrStallRuns } from "./imminent-fixable-runs";
import { type DueSchedule, queueRecurringRuns } from "./imminent-recurring-runs";
import { queueRetryableRuns } from "./imminent-retryable-runs";
import { queueScheduledRuns } from "./imminent-scheduled-runs";
import { queueSleepElapsedRuns } from "./imminent-sleep-elapsed-runs";
import { queueTaskRetryableRuns } from "./imminent-task-retryable-runs";
import type { RepublishBackoff } from "./publish-pending-outbox-entries";
import type { PageProcessingConfig } from "../config/runtime";
import type { Repositories } from "../infra/db/types";
import type { TimerPriorityQueues } from "../infra/timer/timer-priority-queues";
import type { Ranked } from "../lib/rank";
import type { DaemonContext } from "../middleware/context";
import { scheduleRowToDomain } from "../service/schedule-service";

interface ProcessDueTimersConfig {
	overshootMs: number;
	republishBackoff: RepublishBackoff;
	maxOccurrencesCaughtUpPerSchedulePerPass: number;
	lookaheadWindowMs: number;
	awaitingFixMaxAgeMs: number;
	chunkByTimerType: Record<TimerType, PageProcessingConfig["chunk"]>;
}

export interface ProcessDueTimersDeps {
	repos: Repositories;
	timerPriorityQueues: TimerPriorityQueues;
	publisher?: Publisher;
	configProvider: ConfigProvider<ProcessDueTimersConfig>;
}

export async function processDueTimers(
	context: DaemonContext,
	deps: ProcessDueTimersDeps,
	dueTimers: NonEmptyArray<DueTimer>
): Promise<void> {
	const { repos, publisher, timerPriorityQueues, configProvider } = deps;

	const timersByType = groupBy(dueTimers, (timer) => [timer.type, timer]);

	const promises: Promise<void>[] = [];

	for (const [timerType, timers] of timersByType) {
		const chunkConfig = configProvider.config.chunkByTimerType[timerType];

		if (timerType === "recurring") {
			const idSet = new Set(timers.map((timer) => timer.id));
			const rows = await repos.schedule.listActiveByIds(context, Array.from(idSet) as NonEmptyArray<string>);
			const schedules: DueSchedule[] = rows.map(({ schedule, workflow }) => ({
				...scheduleRowToDomain(schedule, workflow),
				workflowId: schedule.workflowId,
				namespaceId: schedule.namespaceId as NamespaceId,
				workflowRunInputHash: schedule.workflowRunInputHash,
				clientHasherApplied: schedule.clientHasherApplied,
				clientCodecApplied: schedule.clientCodecApplied,
				definitionInputCodecApplied: schedule.definitionInputCodecApplied,
			}));
			if (!isNonEmptyArray(schedules)) {
				continue;
			}
			promises.push(
				queueRecurringRuns(
					context,
					{ repos, publisher, timerPriorityQueues },
					schedules,
					configProvider.config.republishBackoff,
					{
						maxOccurrencesCaughtUpPerSchedulePerPass: configProvider.config.maxOccurrencesCaughtUpPerSchedulePerPass,
						lookaheadWindowMs: configProvider.config.lookaheadWindowMs,
						overshootMs: configProvider.config.overshootMs,
						chunk: chunkConfig,
					}
				)
			);
		} else {
			const rankById = new Map(timers.map((timer) => [timer.id, timer.rank]));
			const runStatus = timerTypeToWorkflowRunStatus[timerType];
			// The queue never drops a timer, so one can pop for a run that has since been suspended on a
			// later due time. The run's own due time decides.
			const runs = await repos.workflowRun.listDueByIdsAndStatus(context, {
				ids: Array.from(rankById.keys()) as NonEmptyArray<string>,
				status: runStatus,
				dueBy: Date.now() as TimestampMs,
			});

			const rankedRuns: Ranked<(typeof runs)[number]>[] = [];
			for (const run of runs) {
				const rank = rankById.get(run.id);
				if (rank !== undefined) {
					rankedRuns.push({ ...run, rank });
				}
			}
			if (!isNonEmptyArray(rankedRuns)) {
				continue;
			}

			switch (timerType) {
				case "sleep": {
					promises.push(
						queueSleepElapsedRuns(context, repos, publisher, configProvider.config.republishBackoff, rankedRuns, {
							chunk: chunkConfig,
						})
					);
					break;
				}
				case "retry": {
					promises.push(
						queueRetryableRuns(context, repos, publisher, configProvider.config.republishBackoff, rankedRuns, {
							chunk: chunkConfig,
						})
					);
					break;
				}
				case "task_retry": {
					promises.push(
						queueTaskRetryableRuns(context, repos, publisher, configProvider.config.republishBackoff, rankedRuns, {
							chunk: chunkConfig,
						})
					);
					break;
				}
				case "recheck": {
					promises.push(
						recheckOrStallRuns(context, repos, publisher, configProvider.config.republishBackoff, rankedRuns, {
							maxAgeMs: configProvider.config.awaitingFixMaxAgeMs,
							chunk: chunkConfig,
						})
					);
					break;
				}
				case "event_wait_timeout": {
					promises.push(
						queueEventWaitTimedOutRuns(context, repos, publisher, configProvider.config.republishBackoff, rankedRuns, {
							chunk: chunkConfig,
						})
					);
					break;
				}
				case "child_wait_timeout": {
					promises.push(
						queueChildRunWaitTimedOutRuns(
							context,
							repos,
							publisher,
							configProvider.config.republishBackoff,
							rankedRuns,
							{ chunk: chunkConfig }
						)
					);
					break;
				}
				case "scheduled": {
					promises.push(
						queueScheduledRuns(context, repos, publisher, configProvider.config.republishBackoff, rankedRuns, {
							chunk: chunkConfig,
						})
					);
					break;
				}
				default: {
					timerType satisfies never;
				}
			}
		}
	}

	await Promise.all(promises);
}

const timerTypeToWorkflowRunStatus: Record<Exclude<TimerType, "recurring">, TimedWorkflowRunStatus> = {
	sleep: "sleeping",
	retry: "awaiting_retry",
	task_retry: "awaiting_task_retry",
	recheck: "awaiting_fix",
	event_wait_timeout: "awaiting_event",
	child_wait_timeout: "awaiting_child_workflow",
	scheduled: "scheduled",
};
