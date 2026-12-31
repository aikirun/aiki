import { describe, expect, test } from "vitest";

import { formatDuration } from "./format";

describe("formatDuration", () => {
	for (const { durationMs, formatted } of [
		{ durationMs: 0, formatted: "0ms" },
		{ durationMs: 500, formatted: "500ms" },
		{ durationMs: 300_000, formatted: "5m" },
		{ durationMs: 5_400_000, formatted: "1h 30m" },
		{ durationMs: 86_400_000, formatted: "1d" },
		{ durationMs: 86_401_000, formatted: "1d 1s" },
		{ durationMs: 93_784_005, formatted: "1d 2h 3m 4s 5ms" },
	]) {
		test(`writes ${durationMs} milliseconds as ${formatted}`, () => {
			expect(formatDuration(durationMs)).toBe(formatted);
		});
	}
});
