import {
	childWorkflowRunInfoFactory,
	completedSleepFactory,
	runningWorkflowRunRecordFactory,
} from "@aikirun/testing/data-factory/workflow/run";
import { completedTaskInfoFactory } from "@aikirun/testing/data-factory/workflow/task";
import type { WorkflowRunAddress } from "@aikirun/types/workflow/run";
import type { TaskAddress } from "@aikirun/types/workflow/task";
import { describe, expect, test } from "vitest";

import { createReplayManifest } from "./manifest";

const taskAddressA = "task-addr-a" as TaskAddress;
const taskAddressB = "task-addr-b" as TaskAddress;
const childRunAddressA = "child-addr-a" as WorkflowRunAddress;
const childRunAddressB = "child-addr-b" as WorkflowRunAddress;

describe("createReplayManifest", () => {
	describe("consumeNextTask", () => {
		test("returns the tasks for an address in order", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					tasks: {
						[taskAddressA]: [
							completedTaskInfoFactory.build({ id: "t1" }),
							completedTaskInfoFactory.build({ id: "t2" }),
						],
					},
				})
			);

			expect(manifest.consumeNextTask(taskAddressA)?.id).toBe("t1");
			expect(manifest.consumeNextTask(taskAddressA)?.id).toBe("t2");
		});

		test("returns the complete task info", () => {
			const task = completedTaskInfoFactory.build({ id: "t1" });
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({ tasks: { [taskAddressA]: [task] } })
			);

			expect(manifest.consumeNextTask(taskAddressA)).toEqual(task);
		});

		test("returns undefined once an address is exhausted", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					tasks: { [taskAddressA]: [completedTaskInfoFactory.build()] },
				})
			);

			manifest.consumeNextTask(taskAddressA);
			expect(manifest.consumeNextTask(taskAddressA)).toBeUndefined();
		});

		test("returns undefined for an unknown address", () => {
			const manifest = createReplayManifest(runningWorkflowRunRecordFactory.build());

			expect(manifest.consumeNextTask(taskAddressA)).toBeUndefined();
		});

		test("tracks a separate cursor per address", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					tasks: {
						[taskAddressA]: [
							completedTaskInfoFactory.build({ id: "a1" }),
							completedTaskInfoFactory.build({ id: "a2" }),
						],
						[taskAddressB]: [completedTaskInfoFactory.build({ id: "b1" })],
					},
				})
			);

			expect(manifest.consumeNextTask(taskAddressA)?.id).toBe("a1");
			expect(manifest.consumeNextTask(taskAddressB)?.id).toBe("b1");
			expect(manifest.consumeNextTask(taskAddressA)?.id).toBe("a2");
			expect(manifest.consumeNextTask(taskAddressB)).toBeUndefined();
		});
	});

	describe("consumeNextChildWorkflowRun", () => {
		test("returns the child runs for an address in order", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					childWorkflowRuns: {
						[childRunAddressA]: [
							childWorkflowRunInfoFactory.build({ id: "c1" }),
							childWorkflowRunInfoFactory.build({ id: "c2" }),
						],
					},
				})
			);

			expect(manifest.consumeNextChildWorkflowRun(childRunAddressA)?.id).toBe("c1");
			expect(manifest.consumeNextChildWorkflowRun(childRunAddressA)?.id).toBe("c2");
		});

		test("returns the complete child run info", () => {
			const childRun = childWorkflowRunInfoFactory.build({ id: "c1" });
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					childWorkflowRuns: { [childRunAddressA]: [childRun] },
				})
			);

			expect(manifest.consumeNextChildWorkflowRun(childRunAddressA)).toEqual(childRun);
		});

		test("returns undefined once an address is exhausted", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					childWorkflowRuns: { [childRunAddressA]: [childWorkflowRunInfoFactory.build()] },
				})
			);

			manifest.consumeNextChildWorkflowRun(childRunAddressA);
			expect(manifest.consumeNextChildWorkflowRun(childRunAddressA)).toBeUndefined();
		});

		test("returns undefined for an unknown address", () => {
			const manifest = createReplayManifest(runningWorkflowRunRecordFactory.build());

			expect(manifest.consumeNextChildWorkflowRun(childRunAddressA)).toBeUndefined();
		});

		test("tracks a separate cursor per address", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					childWorkflowRuns: {
						[childRunAddressA]: [
							childWorkflowRunInfoFactory.build({ id: "a1" }),
							childWorkflowRunInfoFactory.build({ id: "a2" }),
						],
						[childRunAddressB]: [childWorkflowRunInfoFactory.build({ id: "b1" })],
					},
				})
			);

			expect(manifest.consumeNextChildWorkflowRun(childRunAddressA)?.id).toBe("a1");
			expect(manifest.consumeNextChildWorkflowRun(childRunAddressB)?.id).toBe("b1");
			expect(manifest.consumeNextChildWorkflowRun(childRunAddressA)?.id).toBe("a2");
			expect(manifest.consumeNextChildWorkflowRun(childRunAddressB)).toBeUndefined();
		});
	});

	describe("consumeNextSleep", () => {
		test("returns the sleeps of a duration in order", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					sleeps: {
						"60000": [
							completedSleepFactory.build({ id: "s1", durationMs: 60_000 }),
							completedSleepFactory.build({ id: "s2", durationMs: 60_000 }),
						],
					},
				})
			);

			expect(manifest.consumeNextSleep(60_000)?.id).toBe("s1");
			expect(manifest.consumeNextSleep(60_000)?.id).toBe("s2");
		});

		test("returns the complete sleep", () => {
			const sleep = completedSleepFactory.build({ id: "s1", durationMs: 60_000 });
			const manifest = createReplayManifest(runningWorkflowRunRecordFactory.build({ sleeps: { "60000": [sleep] } }));

			expect(manifest.consumeNextSleep(60_000)).toEqual(sleep);
		});

		test("returns undefined once a duration is exhausted", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					sleeps: { "60000": [completedSleepFactory.build({ id: "s1", durationMs: 60_000 })] },
				})
			);

			manifest.consumeNextSleep(60_000);
			expect(manifest.consumeNextSleep(60_000)).toBeUndefined();
		});

		test("returns undefined for a duration with no sleeps", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					sleeps: { "60000": [completedSleepFactory.build({ id: "s1", durationMs: 60_000 })] },
				})
			);

			expect(manifest.consumeNextSleep(90_000)).toBeUndefined();
		});

		test("tracks a separate cursor per duration", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					sleeps: {
						"60000": [
							completedSleepFactory.build({ id: "a1", durationMs: 60_000 }),
							completedSleepFactory.build({ id: "a2", durationMs: 60_000 }),
						],
						"90000": [completedSleepFactory.build({ id: "b1", durationMs: 90_000 })],
					},
				})
			);

			expect(manifest.consumeNextSleep(60_000)?.id).toBe("a1");
			expect(manifest.consumeNextSleep(90_000)?.id).toBe("b1");
			expect(manifest.consumeNextSleep(60_000)?.id).toBe("a2");
			expect(manifest.consumeNextSleep(90_000)).toBeUndefined();
		});
	});

	describe("hasUnconsumedEntries", () => {
		test("is false for an empty manifest", () => {
			const manifest = createReplayManifest(runningWorkflowRunRecordFactory.build());

			expect(manifest.hasUnconsumedEntries()).toBe(false);
		});

		test("is true while tasks remain and false once consumed", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					tasks: { [taskAddressA]: [completedTaskInfoFactory.build()] },
				})
			);

			expect(manifest.hasUnconsumedEntries()).toBe(true);
			manifest.consumeNextTask(taskAddressA);
			expect(manifest.hasUnconsumedEntries()).toBe(false);
		});

		test("is true while child runs remain and false once consumed", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					childWorkflowRuns: { [childRunAddressA]: [childWorkflowRunInfoFactory.build()] },
				})
			);

			expect(manifest.hasUnconsumedEntries()).toBe(true);
			manifest.consumeNextChildWorkflowRun(childRunAddressA);
			expect(manifest.hasUnconsumedEntries()).toBe(false);
		});

		test("is true while sleeps remain and false once consumed", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					sleeps: { "60000": [completedSleepFactory.build({ id: "s1", durationMs: 60_000 })] },
				})
			);

			expect(manifest.hasUnconsumedEntries()).toBe(true);
			manifest.consumeNextSleep(60_000);
			expect(manifest.hasUnconsumedEntries()).toBe(false);
		});

		test("stays true until both tasks and child runs are consumed", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					tasks: { [taskAddressA]: [completedTaskInfoFactory.build()] },
					childWorkflowRuns: { [childRunAddressA]: [childWorkflowRunInfoFactory.build()] },
				})
			);

			expect(manifest.hasUnconsumedEntries()).toBe(true);
			manifest.consumeNextTask(taskAddressA);
			expect(manifest.hasUnconsumedEntries()).toBe(true);
			manifest.consumeNextChildWorkflowRun(childRunAddressA);
			expect(manifest.hasUnconsumedEntries()).toBe(false);
		});
	});

	describe("getUnconsumedEntries", () => {
		test("lists the unconsumed entries of every kind, sorted by id", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					tasks: {
						[taskAddressA]: [
							completedTaskInfoFactory.build({ id: "01", name: "charge", inputHash: "charge-hash" }),
							completedTaskInfoFactory.build({ id: "05", name: "charge", inputHash: "charge-hash" }),
						],
						[taskAddressB]: [completedTaskInfoFactory.build({ id: "03", name: "email", inputHash: "email-hash" })],
					},
					childWorkflowRuns: {
						[childRunAddressA]: [
							childWorkflowRunInfoFactory.build({
								id: "04",
								name: "onboarding",
								versionId: "1.0.0",
								inputHash: "onboarding-hash",
								referenceId: "user-42",
							}),
						],
						[childRunAddressB]: [
							childWorkflowRunInfoFactory.build({
								id: "06",
								name: "billing",
								versionId: "2.0.0",
								inputHash: "billing-hash",
							}),
						],
					},
					sleeps: { "60000": [completedSleepFactory.build({ id: "02", durationMs: 60_000 })] },
				})
			);

			manifest.consumeNextTask(taskAddressA);

			expect(manifest.getUnconsumedEntries()).toEqual([
				{ type: "sleep", id: "02", durationMs: 60_000 },
				{ type: "task", id: "03", name: "email", inputHash: "email-hash" },
				{
					type: "child_workflow",
					id: "04",
					name: "onboarding",
					versionId: "1.0.0",
					inputHash: "onboarding-hash",
					referenceId: "user-42",
				},
				{ type: "task", id: "05", name: "charge", inputHash: "charge-hash" },
				{ type: "child_workflow", id: "06", name: "billing", versionId: "2.0.0", inputHash: "billing-hash" },
			]);
		});

		test("omits consumed tasks across addresses", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					tasks: {
						[taskAddressA]: [
							completedTaskInfoFactory.build({ id: "t1" }),
							completedTaskInfoFactory.build({ id: "t2" }),
						],
						[taskAddressB]: [completedTaskInfoFactory.build({ id: "t3" })],
					},
				})
			);

			manifest.consumeNextTask(taskAddressA);

			expect(manifest.getUnconsumedEntries()).toEqual([
				expect.objectContaining({ type: "task", id: "t2" }),
				expect.objectContaining({ type: "task", id: "t3" }),
			]);
		});

		test("omits consumed child runs", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					childWorkflowRuns: {
						[childRunAddressA]: [
							childWorkflowRunInfoFactory.build({ id: "c1" }),
							childWorkflowRunInfoFactory.build({ id: "c2" }),
						],
					},
				})
			);

			manifest.consumeNextChildWorkflowRun(childRunAddressA);

			expect(manifest.getUnconsumedEntries()).toEqual([expect.objectContaining({ type: "child_workflow", id: "c2" })]);
		});

		test("omits consumed sleeps", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					sleeps: {
						"60000": [
							completedSleepFactory.build({ id: "s1", durationMs: 60_000 }),
							completedSleepFactory.build({ id: "s2", durationMs: 60_000 }),
						],
					},
				})
			);

			manifest.consumeNextSleep(60_000);

			expect(manifest.getUnconsumedEntries()).toEqual([expect.objectContaining({ type: "sleep", id: "s2" })]);
		});

		test("is empty after full consumption", () => {
			const manifest = createReplayManifest(
				runningWorkflowRunRecordFactory.build({
					tasks: { [taskAddressA]: [completedTaskInfoFactory.build({ id: "t1" })] },
					childWorkflowRuns: {
						[childRunAddressA]: [childWorkflowRunInfoFactory.build({ id: "c1" })],
					},
					sleeps: { "60000": [completedSleepFactory.build({ id: "s1", durationMs: 60_000 })] },
				})
			);

			manifest.consumeNextTask(taskAddressA);
			manifest.consumeNextChildWorkflowRun(childRunAddressA);
			manifest.consumeNextSleep(60_000);

			expect(manifest.getUnconsumedEntries()).toEqual([]);
		});
	});
});
