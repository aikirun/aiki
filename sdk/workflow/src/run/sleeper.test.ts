import type { DurationObject } from "@aikirun/lib/duration";
import type { FakeClient } from "@aikirun/testing/client";
import { withFakeClient } from "@aikirun/testing/client";
import { runningWorkflowRunRecordFactory } from "@aikirun/testing/data-factory/workflow/run";
import { completedTaskInfoFactory } from "@aikirun/testing/data-factory/workflow/task";
import { INTERNAL } from "@aikirun/types/symbols";
import type { WorkflowRunId, WorkflowRunRecord } from "@aikirun/types/workflow/run";
import {
	NonDeterminismError,
	WorkflowRunFailedError,
	WorkflowRunRevisionConflictError,
	WorkflowRunStateUnknownError,
	WorkflowRunSuspendedError,
} from "@aikirun/types/workflow/run";
import { describe, expect, test, vi } from "vitest";

import { createReplayManifest } from "./execution/replay/manifest";
import { workflowRunHandle } from "./handle/workflow-run";
import { createSleeper } from "./sleeper";

function createTestSleeper(client: Omit<FakeClient, "verify">, record: WorkflowRunRecord) {
	return createSleeper(workflowRunHandle(client, record), createReplayManifest(record), client.logger);
}

describe("createSleeper", () => {
	describe("first encounter", () => {
		test("transitions the run to sleeping and suspends", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ revision: 0 });
				const sleep = createTestSleeper(client, record);

				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: record.id,
						state: { status: "sleeping", durationMs: 60_000 },
						expectedRevision: 0,
					},
					{ revision: 1, state: { status: "sleeping", durationMs: 60_000, wakeupAt: 0 }, attempts: 1 }
				);

				await expect(sleep({ seconds: 60 })).rejects.toBeInstanceOf(WorkflowRunSuspendedError);
			}));

		test("propagates a non-conflict transition error without suspending", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ revision: 0 });
				const sleep = createTestSleeper(client, record);
				const nonConflictError = { code: "BAD_REQUEST", status: 400 };

				client.api.workflowRun.transitionStateV1.rejectsOnce(
					{
						type: "optimistic",
						id: record.id,
						state: { status: "sleeping", durationMs: 60_000 },
						expectedRevision: 0,
					},
					nonConflictError
				);

				await expect(sleep({ seconds: 60 })).rejects.toBe(nonConflictError);
			}));
	});

	describe("replay", () => {
		test("suspends again without a transition when the recorded sleep is still sleeping", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({
					sleeps: { "60000": [{ id: "sleep-1", status: "sleeping", durationMs: 60_000, wakeupAt: 0 }] },
				});
				const sleep = createTestSleeper(client, record);

				await expect(sleep({ seconds: 60 })).rejects.toBeInstanceOf(WorkflowRunSuspendedError);
			}));

		test("returns cancelled when the recorded sleep was cancelled", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({
					sleeps: { "60000": [{ id: "sleep-2", status: "cancelled", durationMs: 60_000, cancelledAt: 0 }] },
				});
				const sleep = createTestSleeper(client, record);

				expect(await sleep({ seconds: 60 })).toEqual({ cancelled: true });
			}));

		test("returns not-cancelled when the recorded sleep completed", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({
					sleeps: { "60000": [{ id: "sleep-3", status: "completed", durationMs: 60_000, completedAt: 0 }] },
				});
				const sleep = createTestSleeper(client, record);

				expect(await sleep({ seconds: 60 })).toEqual({ cancelled: false });
			}));

		test("fails the run when no recorded sleep has the call's duration", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({
					sleeps: { "60000": [{ id: "sleep-4", status: "completed", durationMs: 60_000, completedAt: 0 }] },
				});
				const sleep = createTestSleeper(client, record);

				const message = `Replay divergence for workflow run ${record.id}: the code called sleep 1m 30s, but the next unused entries are sleep 1m`;
				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: record.id,
						state: {
							status: "failed",
							cause: "self",
							error: expect.objectContaining({ name: "NonDeterminismError", message }),
						},
						expectedRevision: record.revision,
					},
					{ revision: record.revision, state: record.state, attempts: record.attempts }
				);

				await expect(sleep({ seconds: 90 })).rejects.toMatchObject({
					name: "NonDeterminismError",
					message,
				});
			}));

		test("logs the same divergence error the run saves", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({
					sleeps: { "60000": [{ id: "sleep-4", status: "completed", durationMs: 60_000, completedAt: 0 }] },
				});
				const sleep = createTestSleeper(client, record);
				const errorLog = vi.spyOn(client.logger, "error");

				const message = `Replay divergence for workflow run ${record.id}: the code called sleep 1m 30s, but the next unused entries are sleep 1m`;
				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: record.id,
						state: {
							status: "failed",
							cause: "self",
							error: expect.objectContaining({ name: "NonDeterminismError", message }),
						},
						expectedRevision: record.revision,
					},
					{ revision: record.revision, state: record.state, attempts: record.attempts }
				);

				await expect(sleep({ seconds: 90 })).rejects.toBeInstanceOf(NonDeterminismError);

				expect(errorLog.mock.calls).toEqual([
					[
						"Replay divergence",
						{
							"aiki.sleepDurationMs": 90_000,
							err: expect.objectContaining({ name: "NonDeterminismError", message }),
						},
					],
				]);
			}));

		test("fails the run when a recorded task has not been replayed yet", () =>
			withFakeClient(async (client) => {
				const reserveStock = completedTaskInfoFactory.build({ id: "task-1" });
				const record = runningWorkflowRunRecordFactory.build({
					tasks: { "reserve-stock:hash": [reserveStock] },
				});
				const sleep = createTestSleeper(client, record);

				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: record.id,
						state: expect.objectContaining({ status: "failed", cause: "self" }),
						expectedRevision: record.revision,
					},
					{ revision: record.revision, state: record.state, attempts: record.attempts }
				);

				await expect(sleep({ seconds: 60 })).rejects.toBeInstanceOf(NonDeterminismError);
			}));
	});

	describe("cursor", () => {
		test("takes recorded sleeps of one duration in order", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({
					sleeps: {
						"60000": [
							{ id: "sleep-5", status: "completed", durationMs: 60_000, completedAt: 0 },
							{ id: "sleep-6", status: "cancelled", durationMs: 60_000, cancelledAt: 1 },
						],
					},
				});
				const sleep = createTestSleeper(client, record);

				expect(await sleep({ seconds: 60 })).toEqual({ cancelled: false });
				expect(await sleep({ seconds: 60 })).toEqual({ cancelled: true });
			}));

		test("keeps a separate queue per duration", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({
					sleeps: {
						"60000": [{ id: "sleep-7", status: "cancelled", durationMs: 60_000, cancelledAt: 0 }],
						"90000": [{ id: "sleep-8", status: "completed", durationMs: 90_000, completedAt: 1 }],
					},
				});
				const sleep = createTestSleeper(client, record);

				expect(await sleep({ seconds: 90 })).toEqual({ cancelled: false });
				expect(await sleep({ seconds: 60 })).toEqual({ cancelled: true });
			}));

		test("sleeps again once every recorded entry is taken", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({
					sleeps: { "60000": [{ id: "sleep-9", status: "completed", durationMs: 60_000, completedAt: 0 }] },
				});
				const sleep = createTestSleeper(client, record);

				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: record.id,
						state: { status: "sleeping", durationMs: 90_000 },
						expectedRevision: record.revision,
					},
					{ revision: record.revision + 1, state: { status: "sleeping", durationMs: 90_000, wakeupAt: 0 }, attempts: 1 }
				);

				expect(await sleep({ seconds: 60 })).toEqual({ cancelled: false });
				await expect(sleep({ seconds: 90 })).rejects.toBeInstanceOf(WorkflowRunSuspendedError);
			}));
	});

	describe("ending the execution", () => {
		test("ends the execution when the sleep request gets no response", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ revision: 0 });
				const handle = workflowRunHandle(client, record);
				const sleep = createSleeper(handle, createReplayManifest(record), client.logger);

				client.api.workflowRun.transitionStateV1.rejectsOnce(
					{
						type: "optimistic",
						id: record.id,
						state: { status: "sleeping", durationMs: 60_000 },
						expectedRevision: 0,
					},
					new Error("fetch failed")
				);

				await expect(sleep({ seconds: 60 })).rejects.toBeInstanceOf(WorkflowRunStateUnknownError);

				expect(() => handle[INTERNAL].assertExecutionAllowed()).toThrow(WorkflowRunStateUnknownError);
			}));

		test("ends the execution when the run changed before the sleep was recorded", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ revision: 0 });
				const handle = workflowRunHandle(client, record);
				const sleep = createSleeper(handle, createReplayManifest(record), client.logger);

				client.api.workflowRun.transitionStateV1.rejectsOnce(
					{
						type: "optimistic",
						id: record.id,
						state: { status: "sleeping", durationMs: 60_000 },
						expectedRevision: 0,
					},
					{ code: "WORKFLOW_RUN_REVISION_CONFLICT" }
				);

				await expect(sleep({ seconds: 60 })).rejects.toBeInstanceOf(WorkflowRunRevisionConflictError);

				expect(() => handle[INTERNAL].assertExecutionAllowed()).toThrow(WorkflowRunRevisionConflictError);
			}));

		test("refuses to sleep once the execution has ended", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, record);
				const sleep = createSleeper(handle, createReplayManifest(record), client.logger);

				const suspension = new WorkflowRunSuspendedError(record.id as WorkflowRunId);
				await expect(handle[INTERNAL].executeIfAllowed(() => Promise.reject(suspension))).rejects.toBe(suspension);

				await expect(sleep({ seconds: 60 })).rejects.toBe(suspension);
			}));
	});

	describe("duration limits", () => {
		test("sleeps for exactly ten years", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ revision: 0 });
				const sleep = createTestSleeper(client, record);

				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: record.id,
						state: { status: "sleeping", durationMs: 315_360_000_000 },
						expectedRevision: 0,
					},
					{
						revision: 1,
						state: { status: "sleeping", durationMs: 315_360_000_000, wakeupAt: 0 },
						attempts: 1,
					}
				);

				await expect(sleep({ days: 3650 })).rejects.toBeInstanceOf(WorkflowRunSuspendedError);
			}));

		const invalidDurations: Record<string, { duration: DurationObject; reason: string }> = {
			"longer than ten years": {
				duration: { days: 3651 },
				reason: "Sleep duration 315446400000ms exceeds maximum of 10 years",
			},
			zero: { duration: { seconds: 0 }, reason: "Sleep duration must be greater than zero" },
			"a fraction of a millisecond": {
				duration: { milliseconds: 0.5 },
				reason: "Sleep duration 0.5ms is not a whole number of milliseconds",
			},
			negative: { duration: { hours: -1 }, reason: "'hours' duration must be non-negative. Received: -1" },
			"not a number": {
				duration: { seconds: Number.NaN },
				reason: "'seconds' duration must be finite. Received: NaN",
			},
			infinite: {
				duration: { days: Number.POSITIVE_INFINITY },
				reason: "'days' duration must be finite. Received: Infinity",
			},
		};

		for (const [situation, { duration, reason }] of Object.entries(invalidDurations)) {
			test(`fails the run when the duration is ${situation}`, () =>
				withFakeClient(async (client) => {
					const record = runningWorkflowRunRecordFactory.build({ revision: 0 });
					const sleep = createTestSleeper(client, record);
					const failedState = {
						status: "failed" as const,
						cause: "self" as const,
						error: { name: "InvalidSleepDurationError", message: reason },
					};

					client.api.workflowRun.transitionStateV1.once(
						{ type: "optimistic", id: record.id, state: failedState, expectedRevision: 0 },
						{ revision: 1, state: failedState, attempts: 1 }
					);

					await expect(sleep(duration)).rejects.toBeInstanceOf(WorkflowRunFailedError);
				}));
		}
	});
});
