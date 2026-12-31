import { MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE, MS_PER_SECOND } from "./convert";

/**
 * Writes a duration without rounding, so two different durations never read the same.
 *
 * @param durationMs - A whole, non-negative number of milliseconds
 *
 * @example
 * formatDuration(5_400_000) // => "1h 30m"
 */
export function formatDuration(durationMs: number): string {
	if (durationMs === 0) {
		return "0ms";
	}

	const parts: string[] = [];
	let remainingMs = durationMs;
	for (const { unit, unitMs } of [
		{ unit: "d", unitMs: MS_PER_DAY },
		{ unit: "h", unitMs: MS_PER_HOUR },
		{ unit: "m", unitMs: MS_PER_MINUTE },
		{ unit: "s", unitMs: MS_PER_SECOND },
		{ unit: "ms", unitMs: 1 },
	]) {
		const count = Math.floor(remainingMs / unitMs);
		if (count > 0) {
			parts.push(`${count}${unit}`);
			remainingMs -= count * unitMs;
		}
	}
	return parts.join(" ");
}
