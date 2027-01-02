import { delay, MAX_TIMER_DELAY_MS } from "@aikirun/lib/async";
import { asConfigProvider, type ConfigProvider } from "@aikirun/lib/config";
import type { Logger } from "@aikirun/lib/logger";
import { withRetry } from "@aikirun/lib/retry";
import type { Publisher } from "@aikirun/types/infra/queue";

import { startDueTimersConsumer } from "./due-timers-consumer";
import { processDueTimers } from "./due-timers-processor";
import { processImminentChildRunWaitTimedOutRuns } from "./imminent-child-run-wait-timed-out-runs";
import { processImminentEventWaitTimedOutRuns } from "./imminent-event-wait-timed-out-runs";
import { processImminentFixableRuns } from "./imminent-fixable-runs";
import { processImminentRecurringRuns } from "./imminent-recurring-runs";
import { processImminentRetryableRuns } from "./imminent-retryable-runs";
import { processImminentScheduledRuns } from "./imminent-scheduled-runs";
import { processImminentSleepElapsedRuns } from "./imminent-sleep-elapsed-runs";
import { processImminentTaskRetryableRuns } from "./imminent-task-retryable-runs";
import { publishPendingOutboxEntries } from "./publish-pending-outbox-entries";
import { recoverOverdueOutboxEntries } from "./recover-overdue-outbox-entries";
import { stallAgedOutRuns } from "./stall-aged-out-runs";
import type { ServerRuntimeConfig } from "../config";
import type { Repositories } from "../infra/db/types";
import type { TimerPriorityQueues } from "../infra/timer/timer-priority-queues";
import type { DaemonContext } from "../middleware/context";
import { createDaemonContext } from "../middleware/context";

export interface StartDaemonsDeps {
	repos: Repositories;
	signal: AbortSignal;
	configProvider: ConfigProvider<ServerRuntimeConfig>;
	publisher?: Publisher;
	timerPriorityQueues?: TimerPriorityQueues;
}

const MIN_GAP_FRACTION = 0.2;
const JITTER_FRACTION = 0.1;

export const pollingDaemon = <DaemonConfig>(
	logger: Logger,
	signal: AbortSignal,
	configProvider: ConfigProvider<DaemonConfig>
) => ({
	start<Deps, DaemonOptions>(
		fn: (context: DaemonContext, deps: Deps, options: DaemonOptions) => Promise<void>,
		name: string,
		deps: Deps,
		getConfig: (config: DaemonConfig) => DaemonOptions & { intervalMs: number }
	) {
		return (async () => {
			while (!signal.aborted) {
				const context = createDaemonContext({ name, logger, signal });
				const start = performance.now();
				await withRetry(
					async () => {
						const config = getConfig(configProvider.config);
						await fn(context, deps, config);
						const durationMs = Math.round(performance.now() - start);
						context.logger.debug("Completed", { "aiki.durationMs": durationMs });

						// When a tick runs longer than the interval, the remaining delay goes negative.
						// Without a minimum delay the daemon would scan again immediately, hitting the
						// database hardest exactly when it is slowest.
						// The jitter adds or subtracts (both equally likely) a small random amount, so over
						// many ticks it cancels out and the average pace stays approximately intervalMs.
						// A new random amount is picked every tick, so daemons that started at the same
						// moment drift apart instead of scanning in sync forever.
						// The jitter is added last, so it can pull the delay below the minimum.
						// The most it can subtract is 10% of the interval and the minimum is 20% of the interval,
						// so the daemon always waits at least 10% of the interval.
						// Overlapping scans are safe regardless. This only trims wasted work, so both numbers
						// are rough on purpose and don't need config knobs.
						const durationUntilNextTickMs = config.intervalMs - durationMs;
						const jitterMs = (Math.random() * 2 - 1) * JITTER_FRACTION * config.intervalMs;
						const delayMs = Math.max(MIN_GAP_FRACTION * config.intervalMs, durationUntilNextTickMs) + jitterMs;
						await delay(Math.min(delayMs, MAX_TIMER_DELAY_MS), { signal });
					},
					{ type: "jittered", maxAttempts: Number.POSITIVE_INFINITY, baseDelayMs: 1_000, maxDelayMs: 30_000 },
					{
						signal,
						onError: (err) => {
							if (signal.aborted) {
								return;
							}
							logger.error(`Daemon ${name} failed`, { err });
						},
					}
				).run();
			}
		})();
	},
});

export async function startDaemons(logger: Logger, deps: StartDaemonsDeps): Promise<void> {
	const { repos, signal, configProvider, publisher, timerPriorityQueues } = deps;

	const { start: startPollingDaemon } = pollingDaemon(logger, signal, configProvider.scope("daemons"));

	const daemonPromises: Promise<void>[] = [
		startPollingDaemon(
			processImminentScheduledRuns,
			"process-imminent-scheduled-runs",
			{ repos, publisher, timerPriorityQueue: timerPriorityQueues?.runs },
			(config) => ({
				...config.imminentScheduledRuns,
				republishBackoff: config.publishPendingOutboxEntries.republishBackoff,
				overshootMs: config.dueTimersConsumer.overshootMs,
			})
		),
		startPollingDaemon(
			processImminentSleepElapsedRuns,
			"process-imminent-sleep-elapsed-runs",
			{ repos, publisher, timerPriorityQueue: timerPriorityQueues?.runs },
			(config) => ({
				...config.imminentSleepElapsedRuns,
				republishBackoff: config.publishPendingOutboxEntries.republishBackoff,
				overshootMs: config.dueTimersConsumer.overshootMs,
			})
		),
		startPollingDaemon(
			processImminentRetryableRuns,
			"process-imminent-retryable-runs",
			{ repos, publisher, timerPriorityQueue: timerPriorityQueues?.runs },
			(config) => ({
				...config.imminentRetryableRuns,
				republishBackoff: config.publishPendingOutboxEntries.republishBackoff,
				overshootMs: config.dueTimersConsumer.overshootMs,
			})
		),
		startPollingDaemon(
			processImminentTaskRetryableRuns,
			"process-imminent-task-retryable-runs",
			{ repos, publisher, timerPriorityQueue: timerPriorityQueues?.runs },
			(config) => ({
				...config.imminentTaskRetryableRuns,
				republishBackoff: config.publishPendingOutboxEntries.republishBackoff,
				overshootMs: config.dueTimersConsumer.overshootMs,
			})
		),
		startPollingDaemon(
			processImminentFixableRuns,
			"process-imminent-fixable-runs",
			{ repos, publisher, timerPriorityQueue: timerPriorityQueues?.runs },
			(config) => ({
				...config.imminentFixableRuns,
				republishBackoff: config.publishPendingOutboxEntries.republishBackoff,
				overshootMs: config.dueTimersConsumer.overshootMs,
			})
		),
		startPollingDaemon(
			processImminentEventWaitTimedOutRuns,
			"process-imminent-event-wait-timed-out-runs",
			{ repos, publisher, timerPriorityQueue: timerPriorityQueues?.runs },
			(config) => ({
				...config.imminentEventWaitTimedOutRuns,
				republishBackoff: config.publishPendingOutboxEntries.republishBackoff,
				overshootMs: config.dueTimersConsumer.overshootMs,
			})
		),
		startPollingDaemon(
			processImminentChildRunWaitTimedOutRuns,
			"process-imminent-child-run-wait-timed-out-runs",
			{ repos, publisher, timerPriorityQueue: timerPriorityQueues?.runs },
			(config) => ({
				...config.imminentChildRunWaitTimedOutRuns,
				republishBackoff: config.publishPendingOutboxEntries.republishBackoff,
				overshootMs: config.dueTimersConsumer.overshootMs,
			})
		),
		startPollingDaemon(
			processImminentRecurringRuns,
			"process-imminent-recurring-runs",
			{ repos, publisher, timerPriorityQueues },
			(config) => ({
				...config.imminentRecurringRuns,
				republishBackoff: config.publishPendingOutboxEntries.republishBackoff,
				overshootMs: config.dueTimersConsumer.overshootMs,
			})
		),
		startPollingDaemon(recoverOverdueOutboxEntries, "recover-overdue-outbox-entries", { repos }, (config) => ({
			...config.recoverOverdueOutboxEntries,
			maxAgeMs: config.stallAgedOutRuns.maxAgeMs,
		})),
		startPollingDaemon(stallAgedOutRuns, "stall-aged-out-runs", { repos }, (config) => config.stallAgedOutRuns),
	];

	if (publisher) {
		daemonPromises.push(
			startPollingDaemon(
				publishPendingOutboxEntries,
				"publish-pending-outbox-entries",
				{ repos, publisher },
				(config) => config.publishPendingOutboxEntries
			)
		);
	}

	if (timerPriorityQueues) {
		const processDueTimersConfigProvider = asConfigProvider(() => {
			const config = configProvider.config.daemons;
			return {
				overshootMs: config.dueTimersConsumer.overshootMs,
				republishBackoff: config.publishPendingOutboxEntries.republishBackoff,
				maxOccurrencesCaughtUpPerSchedulePerPass: config.imminentRecurringRuns.maxOccurrencesCaughtUpPerSchedulePerPass,
				lookaheadWindowMs: config.imminentRecurringRuns.lookaheadWindowMs,
				awaitingFixMaxAgeMs: config.imminentFixableRuns.maxAgeMs,
				chunkByTimerType: {
					scheduled: config.imminentScheduledRuns.chunk,
					sleep: config.imminentSleepElapsedRuns.chunk,
					retry: config.imminentRetryableRuns.chunk,
					task_retry: config.imminentTaskRetryableRuns.chunk,
					recheck: config.imminentFixableRuns.chunk,
					event_wait_timeout: config.imminentEventWaitTimedOutRuns.chunk,
					child_wait_timeout: config.imminentChildRunWaitTimedOutRuns.chunk,
					recurring: config.imminentRecurringRuns.chunk,
				},
			};
		});
		for (const timerPriorityQueue of [timerPriorityQueues.runs, timerPriorityQueues.schedules]) {
			daemonPromises.push(
				startDueTimersConsumer(logger, {
					signal,
					timerPriorityQueue,
					processDueTimers: (context, dueTimers) =>
						processDueTimers(
							context,
							{ repos, publisher, timerPriorityQueues, configProvider: processDueTimersConfigProvider },
							dueTimers
						),
					configProvider: configProvider.scope("daemons").scope("dueTimersConsumer"),
				})
			);
		}
	}

	await Promise.allSettled(daemonPromises);
}
