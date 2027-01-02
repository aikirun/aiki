import { describe, expect, test } from "vitest";

import { computeElapsedTimeBackoffMs } from "./backoff";

describe("computeElapsedTimeBackoffMs", () => {
	test("waits the elapsed time when within bounds", () => {
		const baseDelayMs = 5_000;
		const maxDelayMs = 300_000;
		const startedAt = 990_000;
		const now = 1_000_000;

		const result = computeElapsedTimeBackoffMs({ now, startedAt, baseDelayMs, maxDelayMs });

		expect(result).toBe(10_000);
	});

	test("clamps to baseDelayMs when the elapsed time is below it", () => {
		const baseDelayMs = 5_000;
		const maxDelayMs = 300_000;
		const startedAt = 999_000;
		const now = 1_000_000;

		const result = computeElapsedTimeBackoffMs({ now, startedAt, baseDelayMs, maxDelayMs });

		expect(result).toBe(baseDelayMs);
	});

	test("clamps to maxDelayMs when the elapsed time exceeds it", () => {
		const baseDelayMs = 5_000;
		const maxDelayMs = 300_000;
		const startedAt = 600_000;
		const now = 1_000_000;

		const result = computeElapsedTimeBackoffMs({ now, startedAt, baseDelayMs, maxDelayMs });

		expect(result).toBe(maxDelayMs);
	});

	test("returns exactly maxDelayMs when the elapsed time equals the max", () => {
		const baseDelayMs = 5_000;
		const maxDelayMs = 300_000;
		const now = 1_000_000;
		const startedAt = now - maxDelayMs;

		const result = computeElapsedTimeBackoffMs({ now, startedAt, baseDelayMs, maxDelayMs });

		expect(result).toBe(maxDelayMs);
	});

	test("waits grow geometrically across back-to-back cycles until clamped at maxDelayMs", () => {
		const baseDelayMs = 5_000;
		const maxDelayMs = 70_000;
		const startedAt = 0;

		// The first cycle starts once baseDelayMs has passed; each later one starts when the previous wait ends.
		let now = baseDelayMs;
		const backoffs: number[] = [];
		for (let cycle = 0; cycle < 5; cycle++) {
			const backoffMs = computeElapsedTimeBackoffMs({ now, startedAt, baseDelayMs, maxDelayMs });
			backoffs.push(backoffMs);
			now += backoffMs;
		}

		expect(backoffs).toEqual([5_000, 10_000, 20_000, 40_000, 70_000]);
	});
});
