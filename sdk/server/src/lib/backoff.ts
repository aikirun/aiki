/**
 * Waits as long as has already passed since `startedAt`, so each wait roughly doubles the time passed.
 * The wait is clamped to [baseDelayMs, maxDelayMs].
 */
export function computeElapsedTimeBackoffMs(params: {
	now: number;
	startedAt: number;
	baseDelayMs: number;
	maxDelayMs: number;
}): number {
	const { now, startedAt, baseDelayMs, maxDelayMs } = params;
	const elapsedMs = now - startedAt;
	return Math.min(Math.max(elapsedMs, baseDelayMs), maxDelayMs);
}
