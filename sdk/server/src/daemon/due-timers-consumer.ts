import { streamChunks } from "@aikirun/lib/async";
import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import type { ConfigProvider } from "@aikirun/lib/config";
import type { Logger } from "@aikirun/lib/logger";
import { type RetryStrategy, withRetry } from "@aikirun/lib/retry";
import type { DueTimer, TimerPriorityQueue, TimerPriorityQueueWaiter } from "@aikirun/types/infra/timer";

import { computeMaxRank, extractRankDueAtMs } from "../lib/rank";
import type { DaemonContext } from "../middleware/context";
import { createDaemonContext } from "../middleware/context";

export interface DueTimersConsumerDeps {
	signal: AbortSignal;
	timerPriorityQueue: TimerPriorityQueue;
	processDueTimers: (context: DaemonContext, dueTimers: NonEmptyArray<DueTimer>) => Promise<void>;
	configProvider: ConfigProvider<{ pageSize: number; overshootMs: number }>;
}

export async function startDueTimersConsumer(logger: Logger, deps: DueTimersConsumerDeps): Promise<void> {
	const timerPriorityQueueWaiter = deps.timerPriorityQueue.createWaiter();
	deps.signal.addEventListener("abort", () => void timerPriorityQueueWaiter.close(), { once: true });

	try {
		await dueTimersConsumerLoop(logger, deps, timerPriorityQueueWaiter);
	} finally {
		await timerPriorityQueueWaiter.close();
	}
}

async function dueTimersConsumerLoop(
	logger: Logger,
	deps: DueTimersConsumerDeps,
	timerPriorityQueueWaiter: TimerPriorityQueueWaiter
): Promise<void> {
	const { timerPriorityQueue, signal, processDueTimers, configProvider } = deps;

	const retryStrategy: RetryStrategy = {
		type: "jittered",
		maxAttempts: Number.POSITIVE_INFINITY,
		baseDelayMs: 1_000,
		maxDelayMs: 30_000,
	};

	// Peek on startup to discover entries left over from a previous consumer's lifecycle.
	// The waiter only unblocks on new entries, so without this the first wait could block indefinitely.
	const nextTimerResponse = await withRetry(() => timerPriorityQueue.peekNext(), retryStrategy, {
		signal,
		onError: (err: unknown) => {
			if (signal.aborted) {
				return;
			}
			logger.warn("Due timers consumer failed, will retry", { err });
		},
	}).run();
	if (nextTimerResponse.state !== "completed") {
		return;
	}
	let nextTimerDueAtMs = nextTimerResponse.result && extractRankDueAtMs(nextTimerResponse.result.rank);

	while (!signal.aborted) {
		await withRetry(
			async () => {
				let newTimer: { rank: number } | null = null;

				if (nextTimerDueAtMs === null) {
					newTimer = await timerPriorityQueueWaiter.wait(0);
				} else {
					const waitMs = nextTimerDueAtMs - Date.now() + configProvider.config.overshootMs;
					if (waitMs > 0) {
						newTimer = await timerPriorityQueueWaiter.wait(waitMs / 1_000);
					}
				}

				if (signal.aborted) {
					return;
				}

				if (newTimer !== null) {
					const newTimerDueAt = extractRankDueAtMs(newTimer.rank);
					if (newTimerDueAt > Date.now()) {
						if (nextTimerDueAtMs === null || newTimerDueAt < nextTimerDueAtMs) {
							nextTimerDueAtMs = newTimerDueAt;
						}
						return;
					}
				}

				const context = createDaemonContext({ name: "process-due-timers", logger, signal });
				const next = () =>
					timerPriorityQueue.popDue({
						maxRank: computeMaxRank({ dueBy: Date.now() }),
						limit: configProvider.config.pageSize,
					});

				for await (const dueTimers of streamChunks(next, {
					until: (page) => page.length < configProvider.config.pageSize,
				})) {
					try {
						await processDueTimers(context, dueTimers);
					} catch (err) {
						context.logger.error("Failed to process due timers batch", { err });
					}
				}

				const nextTimer = await timerPriorityQueue.peekNext();
				nextTimerDueAtMs = nextTimer && extractRankDueAtMs(nextTimer.rank);
			},
			retryStrategy,
			{
				signal,
				onError: (err: unknown) => {
					if (signal.aborted) {
						return;
					}
					logger.warn("Due timers consumer failed, will retry", { err });
				},
			}
		).run();
	}
}
