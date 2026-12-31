import { hashInput } from "@aikirun/lib/crypto";
import { NotFoundError, ValidationError } from "@aikirun/lib/error";
import { MAX_TIMESTAMP_MS } from "@aikirun/lib/timestamp";
import { asOpaquePayload } from "@aikirun/testing/payload";
import type { NamespaceId } from "@aikirun/types/namespace";
import { describe, expect, test } from "vitest";

import { createTaskStateMachine } from "./task-state-machine";
import { withFakeClock } from "../../testing/clock";
import { namespaceRequestContextFactory } from "../../testing/data-factory/middleware/context";
import { createServiceHarness } from "../../testing/harness";
import { seedClaimedRun } from "../../testing/seed/run";
import { seedRunningTask } from "../../testing/seed/task";

const withHarness = createServiceHarness();

describe("TaskStateMachine transitionState", () => {
	test("accepts a retry delay that puts the next attempt in the last millisecond of the year 9999", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed, taskInfo, latestTaskSequence } = await seedRunningTask({
				namespaceRequestContext: context,
				repos,
				publisher,
			});
			const taskStateMachine = createTaskStateMachine({ repos });
			const now = Date.now();

			await withFakeClock(now, () =>
				taskStateMachine.transitionState(context, {
					workflowRunId: runId,
					expectedWorkflowRunRevision: revisionWhenClaimed,
					sequence: latestTaskSequence + 1,
					id: taskInfo.id,
					attempts: taskInfo.attempts,
					state: {
						status: "awaiting_retry",
						error: { name: "Error", message: "declined" },
						nextAttemptInMs: MAX_TIMESTAMP_MS - now,
					},
				})
			);

			expect(await repos.task.listByWorkflowRunIdWithState(runId)).toEqual([
				expect.objectContaining({
					id: taskInfo.id,
					state: expect.objectContaining({ status: "awaiting_retry", nextAttemptAt: MAX_TIMESTAMP_MS }),
				}),
			]);
		}));

	test("refuses a retry delay that puts the next attempt after the year 9999", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed, taskInfo, latestTaskSequence } = await seedRunningTask({
				namespaceRequestContext: context,
				repos,
				publisher,
			});
			const taskStateMachine = createTaskStateMachine({ repos });
			const now = Date.now();

			const transitioning = withFakeClock(now, () =>
				taskStateMachine.transitionState(context, {
					workflowRunId: runId,
					expectedWorkflowRunRevision: revisionWhenClaimed,
					sequence: latestTaskSequence + 1,
					id: taskInfo.id,
					attempts: taskInfo.attempts,
					state: {
						status: "awaiting_retry",
						error: { name: "Error", message: "declined" },
						nextAttemptInMs: MAX_TIMESTAMP_MS - now + 1,
					},
				})
			);

			await expect(transitioning).rejects.toThrow(ValidationError);
			await expect(transitioning).rejects.toThrow("The retry delay is too long");
		}));

	test("creates a task whose retry delay puts its first retry in the last millisecond of the year 9999", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed } = await seedClaimedRun({
				namespaceRequestContext: context,
				repos,
				publisher,
			});
			const taskStateMachine = createTaskStateMachine({ repos });
			const input = { cardId: "card-1" };
			const now = Date.now();
			const retry = { type: "fixed" as const, maxAttempts: 2, delayMs: MAX_TIMESTAMP_MS - now };

			const taskInfo = await withFakeClock(now, async () =>
				taskStateMachine.transitionState(context, {
					type: "create",
					workflowRunId: runId,
					expectedWorkflowRunRevision: revisionWhenClaimed,
					sequence: 1,
					taskName: "charge-card",
					input: asOpaquePayload(input),
					inputHash: hashInput(input),
					options: { retry },
				})
			);

			expect(await repos.task.listByWorkflowRunIdWithState(runId)).toEqual([
				expect.objectContaining({
					id: taskInfo.id,
					options: { retry },
					state: expect.objectContaining({ status: "running" }),
				}),
			]);
		}));

	test("refuses to create a task whose retry delay puts its first retry after the year 9999", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed } = await seedClaimedRun({
				namespaceRequestContext: context,
				repos,
				publisher,
			});
			const taskStateMachine = createTaskStateMachine({ repos });
			const input = { cardId: "card-1" };
			const now = Date.now();

			const creating = withFakeClock(now, async () =>
				taskStateMachine.transitionState(context, {
					type: "create",
					workflowRunId: runId,
					expectedWorkflowRunRevision: revisionWhenClaimed,
					sequence: 1,
					taskName: "charge-card",
					input: asOpaquePayload(input),
					inputHash: hashInput(input),
					options: { retry: { type: "fixed", maxAttempts: 2, delayMs: MAX_TIMESTAMP_MS - now + 1 } },
				})
			);

			await expect(creating).rejects.toThrow(ValidationError);
			await expect(creating).rejects.toThrow("The retry delay is too long");
		}));

	test("retries a running task as the same attempt", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed, taskInfo, latestTaskSequence } = await seedRunningTask({
				namespaceRequestContext: context,
				repos,
				publisher,
			});

			const taskStateMachine = createTaskStateMachine({ repos });
			await taskStateMachine.transitionState(context, {
				type: "retry",
				workflowRunId: runId,
				expectedWorkflowRunRevision: revisionWhenClaimed,
				sequence: latestTaskSequence + 1,
				id: taskInfo.id,
				attempts: taskInfo.attempts,
			});

			expect(await repos.task.listByWorkflowRunIdWithState(runId)).toEqual([
				expect.objectContaining({ id: taskInfo.id, attempts: taskInfo.attempts, state: { status: "running" } }),
			]);
			const { rows } = await repos.workflowRunOrTaskStateTransition.listByRunId(runId, 50, undefined, { order: "asc" });
			expect(rows.filter((row) => row.type === "task")).toEqual([
				expect.objectContaining({
					taskId: taskInfo.id,
					taskSequence: latestTaskSequence,
					attempt: taskInfo.attempts,
					state: { status: "running" },
				}),
				expect.objectContaining({
					taskId: taskInfo.id,
					taskSequence: latestTaskSequence + 1,
					attempt: taskInfo.attempts,
					state: { status: "running" },
				}),
			]);
		}));

	test("does not transition a task belonging to another run", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const otherNamespaceContext = namespaceRequestContextFactory.build({ namespaceId: "other-ns" as NamespaceId });
			const victimTaskSeed = await seedRunningTask({
				namespaceRequestContext: otherNamespaceContext,
				repos,
				publisher,
			});
			const victimRowBefore = await repos.task.getById({
				id: victimTaskSeed.taskInfo.id,
				workflowRunId: victimTaskSeed.runId,
			});

			// The attacker holds a perfectly valid run of their own; only the task is foreign.
			const attackerRunSeed = await seedClaimedRun({
				namespaceRequestContext: context,
				repos,
				publisher,
			});

			const taskStateMachine = createTaskStateMachine({ repos });
			await expect(
				taskStateMachine.transitionState(context, {
					workflowRunId: attackerRunSeed.runId,
					expectedWorkflowRunRevision: attackerRunSeed.revisionWhenClaimed,
					sequence: 1,
					id: victimTaskSeed.taskInfo.id,
					attempts: 2,
					state: { status: "completed", output: asOpaquePayload("hijacked"), definitionOutputCodecApplied: false },
				})
			).rejects.toBeInstanceOf(NotFoundError);

			expect(await repos.task.getById({ id: victimTaskSeed.taskInfo.id, workflowRunId: victimTaskSeed.runId })).toEqual(
				victimRowBefore
			);
		}));

	test("defaults definitionOutputCodecApplied to false when omitted on completed transition", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed, taskInfo, latestTaskSequence } = await seedRunningTask({
				namespaceRequestContext: context,
				repos,
				publisher,
			});

			const output = { reservationId: "rsv-2" };
			const taskStateMachine = createTaskStateMachine({ repos });
			const result = await taskStateMachine.transitionState(context, {
				workflowRunId: runId,
				expectedWorkflowRunRevision: revisionWhenClaimed,
				sequence: latestTaskSequence + 1,
				id: taskInfo.id,
				attempts: taskInfo.attempts,
				state: { status: "completed", output: asOpaquePayload(output) },
			});

			expect(result).toEqual(
				expect.objectContaining({
					id: taskInfo.id,
					state: { status: "completed", output: asOpaquePayload(output), definitionOutputCodecApplied: false },
				})
			);
			expect(await repos.task.listByWorkflowRunIdWithState(runId)).toEqual([
				expect.objectContaining({
					id: taskInfo.id,
					state: { status: "completed", output: asOpaquePayload(output), definitionOutputCodecApplied: false },
				}),
			]);
		}));

	test("preserves definitionOutputCodecApplied true on completed transition", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed, taskInfo, latestTaskSequence } = await seedRunningTask({
				namespaceRequestContext: context,
				repos,
				publisher,
			});

			const output = { reservationId: "rsv-3" };
			const taskStateMachine = createTaskStateMachine({ repos });
			const result = await taskStateMachine.transitionState(context, {
				workflowRunId: runId,
				expectedWorkflowRunRevision: revisionWhenClaimed,
				sequence: latestTaskSequence + 1,
				id: taskInfo.id,
				attempts: taskInfo.attempts,
				state: { status: "completed", output: asOpaquePayload(output), definitionOutputCodecApplied: true },
			});

			expect(result).toEqual(
				expect.objectContaining({
					id: taskInfo.id,
					state: { status: "completed", output: asOpaquePayload(output), definitionOutputCodecApplied: true },
				})
			);
			expect(await repos.task.listByWorkflowRunIdWithState(runId)).toEqual([
				expect.objectContaining({
					id: taskInfo.id,
					state: { status: "completed", output: asOpaquePayload(output), definitionOutputCodecApplied: true },
				}),
			]);
		}));

	test("stores callOrdinal as null when omitted on create", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed } = await seedClaimedRun({
				namespaceRequestContext: context,
				repos,
				publisher,
			});
			const taskStateMachine = createTaskStateMachine({ repos });
			const input = { sku: "SKU-1" };

			const firstTask = await withFakeClock(1_000_000, () =>
				taskStateMachine.transitionState(context, {
					type: "create",
					workflowRunId: runId,
					expectedWorkflowRunRevision: revisionWhenClaimed,
					sequence: 1,
					taskName: "fetch-quote",
					input: asOpaquePayload(input),
					inputHash: hashInput(input),
				})
			);
			const secondTask = await withFakeClock(2_000_000, () =>
				taskStateMachine.transitionState(context, {
					type: "create",
					workflowRunId: runId,
					expectedWorkflowRunRevision: revisionWhenClaimed,
					sequence: 2,
					taskName: "fetch-quote",
					input: asOpaquePayload(input),
					inputHash: hashInput(input),
				})
			);

			expect(await repos.task.listByWorkflowRunIdWithState(runId)).toEqual([
				expect.objectContaining({ id: firstTask.id, callOrdinal: null }),
				expect.objectContaining({ id: secondTask.id, callOrdinal: null }),
			]);
		}));

	test("assigns the next callOrdinal when omitted on a run that already has a numbered task", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed } = await seedClaimedRun({
				namespaceRequestContext: context,
				repos,
				publisher,
			});
			const taskStateMachine = createTaskStateMachine({ repos });
			const input = { sku: "SKU-1" };

			const legacyTask = await withFakeClock(1_000_000, () =>
				taskStateMachine.transitionState(context, {
					type: "create",
					workflowRunId: runId,
					expectedWorkflowRunRevision: revisionWhenClaimed,
					sequence: 1,
					taskName: "fetch-quote",
					input: asOpaquePayload(input),
					inputHash: hashInput(input),
				})
			);
			const numberedTask = await withFakeClock(2_000_000, () =>
				taskStateMachine.transitionState(context, {
					type: "create",
					workflowRunId: runId,
					expectedWorkflowRunRevision: revisionWhenClaimed,
					sequence: 2,
					taskName: "fetch-quote",
					input: asOpaquePayload(input),
					inputHash: hashInput(input),
					callOrdinal: 0,
				})
			);
			const laterLegacyTask = await withFakeClock(3_000_000, () =>
				taskStateMachine.transitionState(context, {
					type: "create",
					workflowRunId: runId,
					expectedWorkflowRunRevision: revisionWhenClaimed,
					sequence: 3,
					taskName: "fetch-quote",
					input: asOpaquePayload(input),
					inputHash: hashInput(input),
				})
			);

			expect(await repos.task.listByWorkflowRunIdWithState(runId)).toEqual([
				expect.objectContaining({ id: legacyTask.id, callOrdinal: null }),
				expect.objectContaining({ id: numberedTask.id, callOrdinal: 0 }),
				expect.objectContaining({ id: laterLegacyTask.id, callOrdinal: 1 }),
			]);
		}));
});
