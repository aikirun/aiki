import { describe, expect, test } from "vitest";

import { getDueOccurrences, getNextOccurrence } from "./schedule-service";

const timestampMs = (iso: string) => new Date(iso).getTime();

describe("getDueOccurrences", () => {
	const NoCap = Number.MAX_SAFE_INTEGER;

	// Hourly on the hour, with 01:00 the next run still owed.
	const nextRunAt = timestampMs("2026-01-01T01:00:00Z");
	const hourlyCron = { type: "cron", expression: "0 * * * *", timezone: "UTC" } as const;
	const hourlyInterval = { type: "interval", everyMs: 60 * 60 * 1_000 } as const;

	test("skip policy: only the most recent missed occurrence is due, and nextRunAt is the one after it", () => {
		expect(
			getDueOccurrences({
				schedule: { spec: hourlyCron, nextRunAt },
				now: timestampMs("2026-01-01T03:15:00Z"),
				maxOccurrences: NoCap,
			})
		).toEqual({
			occurrences: [timestampMs("2026-01-01T03:00:00Z")],
			nextRunAt: timestampMs("2026-01-01T04:00:00Z"),
		});
		expect(
			getDueOccurrences({
				schedule: { spec: hourlyInterval, nextRunAt },
				now: timestampMs("2026-01-01T03:15:00Z"),
				maxOccurrences: NoCap,
			})
		).toEqual({
			occurrences: [timestampMs("2026-01-01T03:00:00Z")],
			nextRunAt: timestampMs("2026-01-01T04:00:00Z"),
		});
	});

	test("cancel_previous policy: same as skip, only the most recent missed occurrence is due", () => {
		expect(
			getDueOccurrences({
				schedule: { spec: { ...hourlyCron, overlapPolicy: "cancel_previous" }, nextRunAt },
				now: timestampMs("2026-01-01T03:15:00Z"),
				maxOccurrences: NoCap,
			})
		).toEqual({
			occurrences: [timestampMs("2026-01-01T03:00:00Z")],
			nextRunAt: timestampMs("2026-01-01T04:00:00Z"),
		});
		expect(
			getDueOccurrences({
				schedule: { spec: { ...hourlyInterval, overlapPolicy: "cancel_previous" }, nextRunAt },
				now: timestampMs("2026-01-01T03:15:00Z"),
				maxOccurrences: NoCap,
			})
		).toEqual({
			occurrences: [timestampMs("2026-01-01T03:00:00Z")],
			nextRunAt: timestampMs("2026-01-01T04:00:00Z"),
		});
	});

	test("allow policy: every occurrence from the next run is due, oldest first, and nextRunAt follows the last", () => {
		expect(
			getDueOccurrences({
				schedule: { spec: { ...hourlyCron, overlapPolicy: "allow" }, nextRunAt },
				now: timestampMs("2026-01-01T03:15:00Z"),
				maxOccurrences: NoCap,
			})
		).toEqual({
			occurrences: [
				timestampMs("2026-01-01T01:00:00Z"),
				timestampMs("2026-01-01T02:00:00Z"),
				timestampMs("2026-01-01T03:00:00Z"),
			],
			nextRunAt: timestampMs("2026-01-01T04:00:00Z"),
		});
		expect(
			getDueOccurrences({
				schedule: { spec: { ...hourlyInterval, overlapPolicy: "allow" }, nextRunAt },
				now: timestampMs("2026-01-01T03:15:00Z"),
				maxOccurrences: NoCap,
			})
		).toEqual({
			occurrences: [
				timestampMs("2026-01-01T01:00:00Z"),
				timestampMs("2026-01-01T02:00:00Z"),
				timestampMs("2026-01-01T03:00:00Z"),
			],
			nextRunAt: timestampMs("2026-01-01T04:00:00Z"),
		});
	});

	test("allow policy: at most the cap's worth of occurrences are due, and nextRunAt is the first one left over", () => {
		expect(
			getDueOccurrences({
				schedule: { spec: { ...hourlyCron, overlapPolicy: "allow" }, nextRunAt },
				now: timestampMs("2026-01-01T03:15:00Z"),
				maxOccurrences: 2,
			})
		).toEqual({
			occurrences: [timestampMs("2026-01-01T01:00:00Z"), timestampMs("2026-01-01T02:00:00Z")],
			nextRunAt: timestampMs("2026-01-01T03:00:00Z"),
		});
		expect(
			getDueOccurrences({
				schedule: { spec: { ...hourlyInterval, overlapPolicy: "allow" }, nextRunAt },
				now: timestampMs("2026-01-01T03:15:00Z"),
				maxOccurrences: 2,
			})
		).toEqual({
			occurrences: [timestampMs("2026-01-01T01:00:00Z"), timestampMs("2026-01-01T02:00:00Z")],
			nextRunAt: timestampMs("2026-01-01T03:00:00Z"),
		});
	});

	test("the next run itself is due when now equals it exactly", () => {
		const exactNextRunAt = timestampMs("2026-01-01T03:00:00Z");
		expect(
			getDueOccurrences({
				schedule: { spec: hourlyCron, nextRunAt: exactNextRunAt },
				now: exactNextRunAt,
				maxOccurrences: NoCap,
			})
		).toEqual({
			occurrences: [exactNextRunAt],
			nextRunAt: timestampMs("2026-01-01T04:00:00Z"),
		});
		expect(
			getDueOccurrences({
				schedule: { spec: { ...hourlyCron, overlapPolicy: "allow" }, nextRunAt: exactNextRunAt },
				now: exactNextRunAt,
				maxOccurrences: NoCap,
			})
		).toEqual({
			occurrences: [exactNextRunAt],
			nextRunAt: timestampMs("2026-01-01T04:00:00Z"),
		});
	});

	test("a cron occurrence in the hour the clocks skip runs at the moved time that day", () => {
		// New York skips 02:00 to 03:00 on 2026-03-08, so the 02:30 occurrence moves to 03:30 EDT.
		const dailyCronAt0230 = { type: "cron", expression: "30 2 * * *", timezone: "America/New_York" } as const;
		const dayBeforeOccurrence = timestampMs("2026-03-07T07:30:00Z");
		const movedOccurrence = timestampMs("2026-03-08T07:30:00Z");
		const dayAfterOccurrence = timestampMs("2026-03-09T06:30:00Z");

		for (const spec of [dailyCronAt0230, { ...dailyCronAt0230, overlapPolicy: "allow" } as const]) {
			expect(
				getDueOccurrences({
					schedule: { spec, nextRunAt: dayBeforeOccurrence },
					now: dayBeforeOccurrence,
					maxOccurrences: NoCap,
				})
			).toEqual({ occurrences: [dayBeforeOccurrence], nextRunAt: movedOccurrence });
			expect(
				getDueOccurrences({
					schedule: { spec, nextRunAt: movedOccurrence },
					now: movedOccurrence,
					maxOccurrences: NoCap,
				})
			).toEqual({ occurrences: [movedOccurrence], nextRunAt: dayAfterOccurrence });
		}
	});

	test("skip policy: a check that runs late past the day the clocks go forward runs only that day's 02:30, moved to 03:30", () => {
		// New York skips 02:00 to 03:00 on 2026-03-08, so the 02:30 occurrence moves to 03:30 EDT.
		// The check runs at 04:00 EDT, with the 2026-03-07 occurrence still the next run.
		const dailyCronAt0230 = { type: "cron", expression: "30 2 * * *", timezone: "America/New_York" } as const;

		expect(
			getDueOccurrences({
				schedule: { spec: dailyCronAt0230, nextRunAt: timestampMs("2026-03-07T07:30:00Z") },
				now: timestampMs("2026-03-08T08:00:00Z"),
				maxOccurrences: NoCap,
			})
		).toEqual({
			occurrences: [timestampMs("2026-03-08T07:30:00Z")],
			nextRunAt: timestampMs("2026-03-09T06:30:00Z"),
		});
	});

	test("when the clocks go forward, the run after 02:00 (moved to 03:00) is 02:15 (moved to 03:15), not the next day's 02:00", () => {
		// New York skips 02:00 to 03:00 on 2026-03-08, so 02:00 and 02:15 move to 03:00 and 03:15 EDT.
		const quarterHourlyCronFrom0200To0245 = {
			type: "cron",
			expression: "*/15 2 * * *",
			timezone: "America/New_York",
		} as const;
		const firstMovedOccurrence = timestampMs("2026-03-08T07:00:00Z");

		for (const spec of [
			quarterHourlyCronFrom0200To0245,
			{ ...quarterHourlyCronFrom0200To0245, overlapPolicy: "allow" } as const,
		]) {
			expect(
				getDueOccurrences({
					schedule: { spec, nextRunAt: firstMovedOccurrence },
					now: firstMovedOccurrence,
					maxOccurrences: NoCap,
				})
			).toEqual({ occurrences: [firstMovedOccurrence], nextRunAt: timestampMs("2026-03-08T07:15:00Z") });
		}
	});

	test("a cron occurrence in the hour the clocks repeat runs once that day", () => {
		// New York repeats 01:00 to 02:00 on 2026-11-01, so 01:30 happens at 05:30Z (EDT) and again at 06:30Z (EST).
		const dailyCronAt0130 = { type: "cron", expression: "30 1 * * *", timezone: "America/New_York" } as const;
		const firstOccurrence = timestampMs("2026-11-01T05:30:00Z");

		for (const spec of [dailyCronAt0130, { ...dailyCronAt0130, overlapPolicy: "allow" } as const]) {
			expect(
				getDueOccurrences({
					schedule: { spec, nextRunAt: firstOccurrence },
					now: firstOccurrence,
					maxOccurrences: NoCap,
				})
			).toEqual({ occurrences: [firstOccurrence], nextRunAt: timestampMs("2026-11-02T06:30:00Z") });
		}
	});

	test("returns null while the next run is still ahead", () => {
		expect(
			getDueOccurrences({
				schedule: { spec: hourlyCron, nextRunAt },
				now: timestampMs("2026-01-01T00:45:00Z"),
				maxOccurrences: NoCap,
			})
		).toBeNull();
		expect(
			getDueOccurrences({
				schedule: { spec: { ...hourlyCron, overlapPolicy: "allow" }, nextRunAt },
				now: timestampMs("2026-01-01T00:45:00Z"),
				maxOccurrences: NoCap,
			})
		).toBeNull();
		expect(
			getDueOccurrences({
				schedule: { spec: hourlyInterval, nextRunAt },
				now: timestampMs("2026-01-01T00:45:00Z"),
				maxOccurrences: NoCap,
			})
		).toBeNull();
		expect(
			getDueOccurrences({
				schedule: { spec: { ...hourlyInterval, overlapPolicy: "allow" }, nextRunAt },
				now: timestampMs("2026-01-01T00:45:00Z"),
				maxOccurrences: NoCap,
			})
		).toBeNull();
	});
});

describe("getNextOccurrence", () => {
	test("a cron activated exactly at one of its times first runs at the time after it", () => {
		const hourlyCron = { type: "cron", expression: "0 * * * *", timezone: "UTC" } as const;

		expect(getNextOccurrence(hourlyCron, timestampMs("2026-01-01T10:00:00Z"))).toBe(
			timestampMs("2026-01-01T11:00:00Z")
		);
	});

	test("when the clocks go forward, a schedule activated at 03:10 first runs at that day's 02:30, moved to 03:30", () => {
		// New York skips 02:00 to 03:00 on 2026-03-08, so the 02:30 occurrence moves to 03:30 EDT (07:30Z).
		// 07:10Z is 03:10 EDT.
		const dailyCronAt0230 = { type: "cron", expression: "30 2 * * *", timezone: "America/New_York" } as const;

		expect(getNextOccurrence(dailyCronAt0230, timestampMs("2026-03-08T07:10:00Z"))).toBe(
			timestampMs("2026-03-08T07:30:00Z")
		);
	});

	test("when the clocks go back, a schedule activated between the two 01:30s first runs at the next day's 01:30", () => {
		// New York repeats 01:00 to 02:00 on 2026-11-01, so 01:30 happens at 05:30Z (EDT) and again at 06:30Z (EST).
		// 06:00Z is the second 01:00, after the first 01:30.
		const dailyCronAt0130 = { type: "cron", expression: "30 1 * * *", timezone: "America/New_York" } as const;

		expect(getNextOccurrence(dailyCronAt0130, timestampMs("2026-11-01T06:00:00Z"))).toBe(
			timestampMs("2026-11-02T06:30:00Z")
		);
	});
});
