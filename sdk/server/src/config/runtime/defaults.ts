import { DEFAULT_CLAIM_IDLE_TIMEOUT_MS } from "@aikirun/types/workflow/run";

import type { ServerRuntimeConfig } from "./schema";

export const defaultServerRuntimeConfig: ServerRuntimeConfig = {
	daemons: {
		imminentScheduledRuns: {
			intervalMs: 10_000,
			pageSize: 1_000,
			lookaheadWindowMs: 30_000,
			chunk: {
				size: 100,
				maxConcurrency: 10,
			},
		},
		imminentSleepElapsedRuns: {
			intervalMs: 10_000,
			pageSize: 1_000,
			lookaheadWindowMs: 30_000,
			chunk: {
				size: 100,
				maxConcurrency: 10,
			},
		},
		imminentRetryableRuns: {
			intervalMs: 10_000,
			pageSize: 1_000,
			lookaheadWindowMs: 30_000,
			chunk: {
				size: 100,
				maxConcurrency: 10,
			},
		},
		imminentTaskRetryableRuns: {
			intervalMs: 10_000,
			pageSize: 1_000,
			lookaheadWindowMs: 30_000,
			chunk: {
				size: 100,
				maxConcurrency: 10,
			},
		},
		imminentEventWaitTimedOutRuns: {
			intervalMs: 10_000,
			pageSize: 1_000,
			lookaheadWindowMs: 30_000,
			chunk: {
				size: 100,
				maxConcurrency: 10,
			},
		},
		imminentChildRunWaitTimedOutRuns: {
			intervalMs: 10_000,
			pageSize: 1_000,
			lookaheadWindowMs: 30_000,
			chunk: {
				size: 100,
				maxConcurrency: 10,
			},
		},
		imminentFixableRuns: {
			intervalMs: 10_000,
			pageSize: 1_000,
			lookaheadWindowMs: 30_000,
			chunk: {
				size: 100,
				maxConcurrency: 10,
			},
			maxAgeMs: 3 * 24 * 60 * 60 * 1_000, // 3 days
		},
		imminentRecurringRuns: {
			intervalMs: 10_000,
			pageSize: 1_000,
			lookaheadWindowMs: 30_000,
			maxOccurrencesCaughtUpPerSchedulePerPass: 3,
			chunk: {
				size: 100,
				maxConcurrency: 10,
			},
		},
		publishPendingOutboxEntries: {
			intervalMs: 10_000,
			pageSize: 1_000,
			chunk: {
				size: 100,
				maxConcurrency: 10,
			},
			leaseDurationMs: 5_000,
			republishBackoff: {
				baseDelayMs: 5_000,
				maxDelayMs: 300_000,
				declinedBackoffMs: 30_000,
			},
		},
		recoverOverdueOutboxEntries: {
			intervalMs: 10_000,
			pageSize: 1_000,
			chunk: {
				size: 100,
				maxConcurrency: 10,
			},
			claimIdleTimeoutMs: DEFAULT_CLAIM_IDLE_TIMEOUT_MS,
		},
		stallAgedOutRuns: {
			intervalMs: 60_000,
			pageSize: 1_000,
			chunk: {
				size: 100,
				maxConcurrency: 10,
			},
			maxAgeMs: 24 * 60 * 60 * 1_000, // 24 hours
		},
		dueTimersConsumer: {
			pageSize: 1_000,
			overshootMs: 30,
		},
	},
	gracefulShutdownTimeoutMs: 5_000,
};
