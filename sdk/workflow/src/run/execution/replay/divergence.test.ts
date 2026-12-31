import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import type { UnconsumedManifestEntry } from "@aikirun/types/workflow/run";
import { describe, expect, test } from "vitest";

import { describeDivergence } from "./divergence";

describe("describeDivergence", () => {
	test("shows a changed task input as one name with two hashes", () => {
		expect(
			describeDivergence({ type: "task", name: "charge", inputHash: "aaaaaaaa3f9a1c2b" }, [
				{ type: "task", id: "1", name: "charge", inputHash: "aaaaaaaa8d04e7aa" },
			])
		).toBe(
			'the code called task "charge" (input 3f9a1c2b), but the next unused entries are task "charge" (input 8d04e7aa)'
		);
	});

	test("writes a child workflow with a reference id as its name, version and reference id", () => {
		expect(
			describeDivergence(
				{
					type: "child_workflow",
					name: "onboarding",
					versionId: "1.0.0",
					inputHash: "aaaaaaaa3f9a1c2b",
					referenceId: "user-42",
				},
				[{ type: "sleep", id: "1", durationMs: 60_000 }]
			)
		).toContain('the code called child workflow "onboarding" version "1.0.0" (reference "user-42"),');
	});

	test("writes a child workflow without a reference id as its name, version and input hash", () => {
		expect(
			describeDivergence(
				{ type: "child_workflow", name: "onboarding", versionId: "1.0.0", inputHash: "aaaaaaaa3f9a1c2b" },
				[{ type: "sleep", id: "1", durationMs: 60_000 }]
			)
		).toContain('the code called child workflow "onboarding" version "1.0.0" (input 3f9a1c2b),');
	});

	test("writes a sleep as its duration", () => {
		expect(
			describeDivergence({ type: "sleep", durationMs: 5_400_000 }, [{ type: "sleep", id: "1", durationMs: 60_000 }])
		).toContain("the code called sleep 1h 30m,");
	});

	const fiveSleeps: NonEmptyArray<UnconsumedManifestEntry> = [
		{ type: "sleep", id: "1", durationMs: 60_000 },
		{ type: "sleep", id: "2", durationMs: 120_000 },
		{ type: "sleep", id: "3", durationMs: 180_000 },
		{ type: "sleep", id: "4", durationMs: 240_000 },
		{ type: "sleep", id: "5", durationMs: 300_000 },
	];

	test("lists five entries in full", () => {
		expect(describeDivergence({ type: "sleep", durationMs: 1_000 }, fiveSleeps)).toBe(
			"the code called sleep 1s, but the next unused entries are sleep 1m, sleep 2m, sleep 3m, sleep 4m, sleep 5m"
		);
	});

	test("counts the entries after the fifth", () => {
		expect(
			describeDivergence({ type: "sleep", durationMs: 1_000 }, [
				...fiveSleeps,
				{ type: "sleep", id: "6", durationMs: 360_000 },
			])
		).toBe(
			"the code called sleep 1s, but the next unused entries are sleep 1m, sleep 2m, sleep 3m, sleep 4m, sleep 5m, and 1 more"
		);
	});
});
