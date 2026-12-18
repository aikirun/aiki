import type { DurationObject } from "@aikirun/lib/duration";
import { toMilliseconds } from "@aikirun/lib/duration";
import type { Logger } from "@aikirun/lib/logger";
import { createSerializableError } from "@aikirun/lib/serializable";
import { INTERNAL } from "@aikirun/types/symbols";
import type {
	ReplayManifest,
	SleepResult,
	UnconsumedManifestEntries,
	WorkflowRunId,
} from "@aikirun/types/workflow/run";
import { NonDeterminismError, WorkflowRunFailedError, WorkflowRunSuspendedError } from "@aikirun/types/workflow/run";

import type { WorkflowRunHandle } from "./handle/workflow-run";

const MAX_SLEEP_YEARS = 10;
const MAX_SLEEP_MS = MAX_SLEEP_YEARS * 365 * 24 * 60 * 60 * 1_000;

export interface Sleeper {
	(duration: DurationObject): Promise<SleepResult>;
	/** @deprecated The name is ignored, and the next release removes this form. Use `sleep(duration)`. */
	(name: string, duration: DurationObject): Promise<SleepResult>;
}

export function createSleeper(
	handle: WorkflowRunHandle<unknown, unknown>,
	replayManifest: ReplayManifest,
	logger: Logger
): Sleeper {
	return (...args: [DurationObject] | [string, DurationObject]): Promise<SleepResult> =>
		handle[INTERNAL].executeIfAllowed(async () => {
			const durationValidation = validateSleepDuration(args.length === 1 ? args[0] : args[1]);
			if (!durationValidation.valid) {
				logger.error("Invalid sleep duration", { "aiki.reason": durationValidation.reason });
				await handle[INTERNAL].transitionStateOptimistic({
					status: "failed",
					cause: "self",
					error: { name: "InvalidSleepDurationError", message: durationValidation.reason },
				});
				throw new WorkflowRunFailedError(handle.run.id as WorkflowRunId, handle.run.attempts);
			}
			const { durationMs } = durationValidation;

			if (replayManifest.hasUnconsumedEntries()) {
				const existingSleep = replayManifest.consumeNextSleep(durationMs);
				if (!existingSleep) {
					return throwNonDeterminismError(handle, durationMs, replayManifest.getUnconsumedEntries(), logger);
				}

				if (existingSleep.status === "sleeping") {
					logger.debug("Already sleeping", {
						"aiki.sleepId": existingSleep.id,
						"aiki.sleepDurationMs": durationMs,
						"aiki.wakeupAt": existingSleep.wakeupAt,
					});
					throw new WorkflowRunSuspendedError(handle.run.id as WorkflowRunId);
				}

				if (existingSleep.status === "cancelled") {
					logger.debug("Sleep cancelled", {
						"aiki.sleepId": existingSleep.id,
						"aiki.sleepDurationMs": durationMs,
						"aiki.cancelledAt": existingSleep.cancelledAt,
					});
					return { cancelled: true };
				}

				existingSleep.status satisfies "completed";
				logger.debug("Sleep completed", {
					"aiki.sleepId": existingSleep.id,
					"aiki.sleepDurationMs": durationMs,
					"aiki.completedAt": existingSleep.completedAt,
				});
				return { cancelled: false };
			}

			await handle[INTERNAL].transitionStateOptimistic({ status: "sleeping", durationMs });
			logger.debug("Going to sleep", { "aiki.sleepDurationMs": durationMs });
			throw new WorkflowRunSuspendedError(handle.run.id as WorkflowRunId);
		});
}

async function throwNonDeterminismError(
	handle: WorkflowRunHandle<unknown, unknown>,
	durationMs: number,
	unconsumedManifestEntries: UnconsumedManifestEntries,
	logger: Logger
): Promise<never> {
	logger.error("Replay divergence", {
		"aiki.sleepDurationMs": durationMs,
		"aiki.unconsumedManifestEntries": unconsumedManifestEntries,
	});
	const err = new NonDeterminismError(handle.run.id as WorkflowRunId, handle.run.attempts, unconsumedManifestEntries);
	await handle[INTERNAL].transitionStateOptimistic({
		status: "failed",
		cause: "self",
		error: createSerializableError(err),
	});
	throw err;
}

type SleepDurationValidationResult = { valid: true; durationMs: number } | { valid: false; reason: string };

function validateSleepDuration(duration: DurationObject): SleepDurationValidationResult {
	let durationMs: number;
	try {
		durationMs = toMilliseconds(duration);
	} catch (err) {
		return { valid: false, reason: err instanceof Error ? err.message : String(err) };
	}

	if (durationMs <= 0) {
		return { valid: false, reason: "Sleep duration must be greater than zero" };
	}
	if (!Number.isInteger(durationMs)) {
		return { valid: false, reason: `Sleep duration ${durationMs}ms is not a whole number of milliseconds` };
	}
	if (durationMs > MAX_SLEEP_MS) {
		return { valid: false, reason: `Sleep duration ${durationMs}ms exceeds maximum of ${MAX_SLEEP_YEARS} years` };
	}
	return { valid: true, durationMs };
}
