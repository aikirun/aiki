import { ulid } from "ulidx";
import { describe, expect, test } from "vitest";

import { toTaskState, toWorkflowRunState } from "./state-transition-row";

describe("toWorkflowRunState", () => {
	test("defaults definitionOutputCodecApplied to false when omitted on a completed state", () => {
		const state = toWorkflowRunState({
			stateTransitionId: ulid(),
			state: { status: "completed", output: { ok: true } },
		});

		expect(state).toEqual({
			status: "completed",
			output: { ok: true },
			definitionOutputCodecApplied: false,
		});
	});

	test("preserves definitionOutputCodecApplied when present on a completed state", () => {
		const state = toWorkflowRunState({
			stateTransitionId: ulid(),
			state: {
				status: "completed",
				output: { ok: true },
				definitionOutputCodecApplied: true,
			},
		});

		expect(state).toEqual({
			status: "completed",
			output: { ok: true },
			definitionOutputCodecApplied: true,
		});
	});

	test("restores missing output key as undefined on a completed state", () => {
		const state = toWorkflowRunState({
			stateTransitionId: ulid(),
			state: {
				status: "completed",
				definitionOutputCodecApplied: false,
			},
		});

		expect("output" in state).toBe(true);
		expect(state).toEqual({
			status: "completed",
			output: undefined,
			definitionOutputCodecApplied: false,
		});
	});

	test("does not add completed-state defaults to non-completed states", () => {
		const state = toWorkflowRunState({ stateTransitionId: ulid(), state: { status: "running" } });

		expect("output" in state).toBe(false);
		expect("definitionOutputCodecApplied" in state).toBe(false);
		expect(state).toEqual({ status: "running" });
	});

	test("keeps the duration a sleeping state carries", () => {
		const state = toWorkflowRunState({
			stateTransitionId: ulid(1_000_000),
			state: { status: "sleeping", sleepName: "cooldown", durationMs: 90_000, wakeupAt: 1_090_000 },
		});

		expect(state).toEqual({ status: "sleeping", sleepName: "cooldown", durationMs: 90_000, wakeupAt: 1_090_000 });
	});

	test("fills the duration of a sleeping state saved without one from its wake time and transition id", () => {
		const state = toWorkflowRunState({
			stateTransitionId: ulid(1_000_000),
			state: { status: "sleeping", sleepName: "cooldown", wakeupAt: 1_090_000 },
		});

		expect(state).toEqual({ status: "sleeping", sleepName: "cooldown", durationMs: 90_000, wakeupAt: 1_090_000 });
	});

	test("reads the wake time of a sleeping state saved under awakeAt", () => {
		const state = toWorkflowRunState({
			stateTransitionId: ulid(1_000_000),
			state: { status: "sleeping", sleepName: "cooldown", awakeAt: 1_090_000 },
		});

		expect(state).toEqual({
			status: "sleeping",
			sleepName: "cooldown",
			awakeAt: 1_090_000,
			durationMs: 90_000,
			wakeupAt: 1_090_000,
		});
	});

	test("fills a duration of 1 ms when the transition id is not before the wake time", () => {
		// A 1 ms sleep whose transition id was minted 2 ms after the clock read.
		const state = toWorkflowRunState({
			stateTransitionId: ulid(1_000_002),
			state: { status: "sleeping", sleepName: "cooldown", wakeupAt: 1_000_001 },
		});

		expect(state).toEqual({ status: "sleeping", sleepName: "cooldown", durationMs: 1, wakeupAt: 1_000_001 });
	});

	test("throws for a sleeping state without a wake time", () => {
		expect(() =>
			toWorkflowRunState({ stateTransitionId: ulid(1_000_000), state: { status: "sleeping", sleepName: "cooldown" } })
		).toThrow("has no wake time");
	});
});

describe("toTaskState", () => {
	test("defaults definitionOutputCodecApplied to false when omitted on a completed state", () => {
		const state = toTaskState({ status: "completed", output: { ok: true } });

		expect(state).toEqual({
			status: "completed",
			output: { ok: true },
			definitionOutputCodecApplied: false,
		});
	});

	test("preserves definitionOutputCodecApplied when present on a completed state", () => {
		const state = toTaskState({
			status: "completed",
			output: { ok: true },
			definitionOutputCodecApplied: true,
		});

		expect(state).toEqual({
			status: "completed",
			output: { ok: true },
			definitionOutputCodecApplied: true,
		});
	});

	test("restores missing output key as undefined on a completed state", () => {
		const state = toTaskState({
			status: "completed",
			definitionOutputCodecApplied: false,
		});

		expect("output" in state).toBe(true);
		expect(state).toEqual({
			status: "completed",
			output: undefined,
			definitionOutputCodecApplied: false,
		});
	});

	test("does not add completed-state defaults to non-completed states", () => {
		const state = toTaskState({ status: "running" });

		expect("output" in state).toBe(false);
		expect("definitionOutputCodecApplied" in state).toBe(false);
		expect(state).toEqual({ status: "running" });
	});
});
