import { MAX_TIMER_DELAY_MS } from "@aikirun/lib/async";
import type { ConfigValidationResult } from "@aikirun/lib/config";
import type { DeepPartial } from "@aikirun/lib/object";
import { type } from "arktype";

import { validateAgainstSchema } from "../validate";

const pageProcessingConfigSchema = type({
	pageSize: "number.integer > 0",
	chunk: {
		size: "number.integer > 0",
		maxConcurrency: "number.integer > 0",
	},
});

const pollingDaemonConfigSchema = pageProcessingConfigSchema.and({
	intervalMs: type("number.integer > 0").atMost(MAX_TIMER_DELAY_MS),
});

const imminentPollingDaemonConfigSchema = pollingDaemonConfigSchema.and({
	lookaheadWindowMs: "number.integer >= 0",
});

const serverRuntimeConfigSchema = type({
	daemons: {
		imminentScheduledRuns: imminentPollingDaemonConfigSchema,
		imminentSleepElapsedRuns: imminentPollingDaemonConfigSchema,
		imminentRetryableRuns: imminentPollingDaemonConfigSchema,
		imminentTaskRetryableRuns: imminentPollingDaemonConfigSchema,
		imminentEventWaitTimedOutRuns: imminentPollingDaemonConfigSchema,
		imminentChildRunWaitTimedOutRuns: imminentPollingDaemonConfigSchema,
		imminentRecurringRuns: imminentPollingDaemonConfigSchema.and({
			maxOccurrencesCaughtUpPerSchedulePerPass: "number.integer > 0",
		}),
		publishPendingOutboxEntries: pollingDaemonConfigSchema.and({
			leaseDurationMs: "number.integer > 0",
			republishBackoff: {
				baseDelayMs: "number.integer >= 0",
				maxDelayMs: "number.integer >= 0",
				declinedBackoffMs: "number.integer >= 0",
			},
		}),
		recoverOverdueOutboxEntries: pollingDaemonConfigSchema.and({
			claimIdleTimeoutMs: "number.integer > 0",
		}),
		stallUndeliverableRuns: pollingDaemonConfigSchema,
		dueTimersConsumer: {
			pageSize: "number.integer > 0",
			overshootMs: "number.integer >= 0",
		},
	},
	undeliverableRunMaxAgeMs: "number.integer > 0",
	gracefulShutdownTimeoutMs: type("number.integer >= 0").atMost(MAX_TIMER_DELAY_MS),
});

export type PageProcessingConfig = typeof pageProcessingConfigSchema.infer;

export type ServerRuntimeConfig = typeof serverRuntimeConfigSchema.infer;

export interface DeprecatedServerRuntimeConfig {
	daemons?: {
		imminentRecurringRuns?: {
			/**
			 * @deprecated Use `maxOccurrencesCaughtUpPerSchedulePerPass`, which wins when both are set.
			 * This name will be removed in the next release.
			 */
			maxOccurrencesPerSchedule?: number;
		};
	};
}

export type ServerRuntimeConfigOverrides = DeepPartial<ServerRuntimeConfig> & DeprecatedServerRuntimeConfig;

export function validateServerRuntimeConfig(config: ServerRuntimeConfig): ConfigValidationResult {
	return validateAgainstSchema(serverRuntimeConfigSchema, config);
}

const serverRuntimeConfigWithoutUndeclaredKeysSchema = serverRuntimeConfigSchema.onDeepUndeclaredKey("reject");

/** The paths of the keys in `config` that the schema does not declare, such as a deprecated or misspelled key. */
export function findUndeclaredServerRuntimeConfigKeys(config: ServerRuntimeConfig): string[] {
	const result = serverRuntimeConfigWithoutUndeclaredKeysSchema(config);
	if (!(result instanceof type.errors)) {
		return [];
	}
	return result.filter((error) => error.expected === "removed").map((error) => error.propString);
}
