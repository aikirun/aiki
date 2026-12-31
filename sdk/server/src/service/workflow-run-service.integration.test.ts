import { createBinaryLatch, settleWithin } from "@aikirun/lib/async";
import { asConfigProvider } from "@aikirun/lib/config";
import { hashInput } from "@aikirun/lib/crypto";
import { NotFoundError, ValidationError } from "@aikirun/lib/error";
import { noopLogger } from "@aikirun/lib/logger";
import { MAX_TIMESTAMP_MS, type TimestampMs } from "@aikirun/lib/timestamp";
import { inMemoryTimerPriorityQueue } from "@aikirun/memory";
import { asOpaquePayload } from "@aikirun/testing/payload";
import type { WorkflowRunTransitionStateResponseV1 } from "@aikirun/types/api/workflow-run";
import type { AttributeEntry } from "@aikirun/types/attribute";
import type { TimerPriorityQueue } from "@aikirun/types/infra/timer";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { TerminalWorkflowRunStatus, WorkflowRunId } from "@aikirun/types/workflow/run";
import { ulid } from "ulidx";
import { describe, expect, test } from "vitest";

import { createAttributeService } from "./attribute-service";
import { discardStaleTasks } from "./discard-stale-tasks";
import { createTaskStateMachine } from "./state-machine/task-state-machine";
import {
	createWorkflowRunStateMachine,
	type WorkflowRunStateMachine,
} from "./state-machine/workflow-run-state-machine";
import { createWorkflowRunAttributeService } from "./workflow-run-attribute-service";
import { WorkflowRunReferenceConflictError, WorkflowRunRevisionConflictError } from "../errors";
import type { Repositories } from "../infra/db/types";
import { createImminentTimerQueue, type ImminentTimerQueue } from "../infra/timer/imminent-timer-queue";
import { computeRank } from "../lib/rank";
import type { NamespaceRequestContext } from "../middleware/context";
import { createEventService } from "../service/event-service";
import { createWorkflowRunService } from "../service/workflow-run-service";
import { withFakeClock } from "../testing/clock";
import { namespaceRequestContextFactory } from "../testing/data-factory/middleware/context";
import { createServiceHarness, withRepos } from "../testing/harness";
import { seedActiveAttribute, seedInactiveAttribute } from "../testing/seed/attribute";
import { seedClaimedRun, seedCompletedRun, seedScheduledRun } from "../testing/seed/run";
import { seedCompletedTask, seedRunningTask, seedRunningTaskOnRun } from "../testing/seed/task";

const withHarness = createServiceHarness();

function createService(repos: Repositories, imminentTimerQueue?: ImminentTimerQueue) {
	const workflowRunStateMachine = createWorkflowRunStateMachine({ repos, imminentTimerQueue });
	return {
		service: createWorkflowRunService({ repos, imminentTimerQueue }),
		stateMachine: workflowRunStateMachine,
	};
}

function createTimerPriorityQueue() {
	return inMemoryTimerPriorityQueue()({ logger: noopLogger });
}

function createTestImminentTimerQueue(params: {
	timerPriorityQueue: TimerPriorityQueue;
	lookaheadWindowMs: number;
}): ImminentTimerQueue {
	return createImminentTimerQueue({
		timerPriorityQueue: params.timerPriorityQueue,
		configProvider: asConfigProvider(() => ({ lookaheadWindowMs: params.lookaheadWindowMs, overshootMs: 0 })),
		logger: noopLogger,
	});
}

describe("WorkflowRunService getWorkflowRunById", () => {
	test("returns workflow run record content including source", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);

			const input = { orderId: "order-1" };
			const inputHash = hashInput(input);
			const runId = await service.createWorkflowRun(context, {
				name: "checkout",
				versionId: "v1",
				input: asOpaquePayload(input),
				inputHash: { value: inputHash },
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
				options: { pool: "eu-west" },
			});

			const run = await service.getWorkflowRunById(context, runId, undefined);

			expect(run).toEqual(
				expect.objectContaining({
					id: runId,
					name: "checkout",
					versionId: "v1",
					source: "user",
					createdAt: expect.any(Number),
					revision: 0,
					stateTransitionId: expect.any(String),
					input: asOpaquePayload({ orderId: "order-1" }),
					inputHash,
					clientHasherApplied: false,
					clientCodecApplied: false,
					definitionInputCodecApplied: false,
					options: { pool: "eu-west" },
					attempts: 1,
					tasks: {},
					sleeps: {},
					eventsOrWaitTimeouts: {},
					childWorkflowRuns: {},
					state: expect.objectContaining({
						status: "scheduled",
						reason: "new",
						scheduledAt: expect.any(Number),
					}),
				})
			);
		}));

	test("records that the client and definition input codecs were applied", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);

			const input = { orderId: "order-1" };
			const runId = await service.createWorkflowRun(context, {
				name: "checkout",
				versionId: "v1",
				input: asOpaquePayload(input),
				inputHash: { value: hashInput(input) },
				clientHasherApplied: false,
				clientCodecApplied: true,
				definitionInputCodecApplied: true,
			});

			expect(await service.getWorkflowRunById(context, runId, undefined)).toEqual(
				expect.objectContaining({
					id: runId,
					clientCodecApplied: true,
					definitionInputCodecApplied: true,
				})
			);
		}));

	test("defaults definitionInputCodecApplied to false when omitted on create", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);

			const input = { orderId: "order-1" };
			const runId = await service.createWorkflowRun(context, {
				name: "checkout",
				versionId: "v1",
				input: asOpaquePayload(input),
				inputHash: { value: hashInput(input) },
				clientHasherApplied: false,
				clientCodecApplied: false,
			});

			expect(await service.getWorkflowRunById(context, runId, undefined)).toEqual(
				expect.objectContaining({
					id: runId,
					definitionInputCodecApplied: false,
				})
			);
		}));

	test("finds the run only under the workflow version it belongs to", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);

			const input = { orderId: "order-1" };
			const runId = await service.createWorkflowRun(context, {
				name: "checkout",
				versionId: "v1",
				input: asOpaquePayload(input),
				inputHash: { value: hashInput(input) },
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
			});

			expect(await service.getWorkflowRunById(context, runId, { name: "checkout", versionId: "v1" })).toEqual(
				expect.objectContaining({ id: runId })
			);
			await expect(
				service.getWorkflowRunById(context, runId, { name: "checkout", versionId: "v2" })
			).rejects.toBeInstanceOf(NotFoundError);
		}));

	test("records that a client hasher was applied", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);

			const runId = await service.createWorkflowRun(context, {
				name: "checkout",
				versionId: "v1",
				input: asOpaquePayload({ orderId: "order-1" }),
				inputHash: { value: "client-hash" },
				clientHasherApplied: true,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
			});

			expect(await service.getWorkflowRunById(context, runId, undefined)).toEqual(
				expect.objectContaining({ id: runId, clientHasherApplied: true })
			);
		}));

	test("keeps the client codec policy the run was created with", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);

			const input = { orderId: "order-1" };
			const runId = await service.createWorkflowRun(context, {
				name: "checkout",
				versionId: "v1",
				input: asOpaquePayload(input),
				inputHash: { value: hashInput(input) },
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
				options: { clientCodecPolicy: "skip" },
			});

			expect(await service.getWorkflowRunById(context, runId, undefined)).toEqual(
				expect.objectContaining({ id: runId, options: { clientCodecPolicy: "skip" } })
			);
		}));

	test("returns the run's tasks", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, taskInfo } = await seedRunningTask({
				namespaceRequestContext: context,
				repos,
				publisher,
			});

			const { service } = createService(repos);
			const run = await service.getWorkflowRunById(context, runId, undefined);
			expect(Object.values(run.tasks)).toEqual([
				[
					{
						id: taskInfo.id,
						name: taskInfo.name,
						state: { status: "running" },
						inputHash: taskInfo.inputHash,
						options: undefined,
						attempts: 1,
					},
				],
			]);
		}));

	test("returns the run's events with each sender's declaration", () =>
		withHarness(async ({ context, repos, publisher }) => {
			// The seeded run declares no client codec; the sender declares one.
			const { runId } = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const { service, stateMachine } = createService(repos);
			const encodedData = asOpaquePayload({ encoded: "TRK-1" });

			await createEventService({ repos, workflowRunStateMachine: stateMachine }).sendEventToWorkflowRun(context, {
				runId: runId as WorkflowRunId,
				eventName: "orderShipped",
				data: encodedData,
				clientCodecApplied: true,
				reference: undefined,
			});

			const run = await service.getWorkflowRunById(context, runId, undefined);
			expect(run.eventsOrWaitTimeouts).toEqual({
				orderShipped: [expect.objectContaining({ type: "event", data: encodedData, clientCodecApplied: true })],
			});
		}));

	test("returns the run's sleeps grouped by requested duration, in the order they were recorded", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId } = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			await repos.sleep.create({
				id: "01-cooldown",
				workflowRunId: runId,
				status: "completed",
				durationMs: 60_000,
				wakeupAt: 1_000_000 as TimestampMs,
				completedAt: 1_000_000 as TimestampMs,
			});
			await repos.sleep.create({
				id: "02-warmup",
				workflowRunId: runId,
				status: "cancelled",
				durationMs: 30_000,
				wakeupAt: 3_000_000 as TimestampMs,
				cancelledAt: 2_000_000 as TimestampMs,
			});
			await repos.sleep.create({
				id: "03-cooldown",
				workflowRunId: runId,
				status: "completed",
				durationMs: 60_000,
				wakeupAt: 4_000_000 as TimestampMs,
				completedAt: 4_000_000 as TimestampMs,
			});

			const { service } = createService(repos);
			const run = await service.getWorkflowRunById(context, runId, undefined);
			expect(run.sleeps).toEqual({
				"60000": [
					{ id: "01-cooldown", status: "completed", durationMs: 60_000, completedAt: 1_000_000 },
					{ id: "03-cooldown", status: "completed", durationMs: 60_000, completedAt: 4_000_000 },
				],
				"30000": [{ id: "02-warmup", status: "cancelled", durationMs: 30_000, cancelledAt: 2_000_000 }],
			});
		}));

	test("returns each child with the parent's revision and sequence from when the child was started", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parent = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });

			const { service } = createService(repos);
			const childInput = { orderId: "order-9" };
			const childRunId = await service.createWorkflowRun(context, {
				name: parent.workflowName,
				versionId: parent.workflowVersionId,
				input: asOpaquePayload(childInput),
				inputHash: { value: hashInput(childInput) },
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
				parent: { workflowRunId: parent.runId, expectedRevision: parent.revisionWhenClaimed, sequence: 3 },
			});

			const parentRun = await service.getWorkflowRunById(context, parent.runId, undefined);

			expect(Object.values(parentRun.childWorkflowRuns).flat()).toEqual([
				expect.objectContaining({
					id: childRunId,
					parentWorkflowRunRevision: parent.revisionWhenClaimed,
					parentWorkflowRunSequence: 3,
				}),
			]);
		}));

	test("returns tasks at the same address in callOrdinal order and computes nextTaskCallOrdinal from live tasks", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const deps = { namespaceRequestContext: context, repos, publisher };
			const claimedRun = await seedClaimedRun(deps);
			const { service } = createService(repos);
			const taskStateMachine = createTaskStateMachine({ repos });

			const emptyRun = await service.getWorkflowRunById(context, claimedRun.runId, undefined);
			expect(emptyRun.nextTaskCallOrdinal).toBe(0);

			// Mint callOrdinal 1 before callOrdinal 0 so its ULID sorts first.
			const secondCall = await withFakeClock(1_000_000, () =>
				seedRunningTaskOnRun(deps, claimedRun, { taskName: "fetch-quote", input: "SKU-1", callOrdinal: 1 })
			);
			const firstCall = await withFakeClock(2_000_000, () =>
				seedRunningTaskOnRun(
					deps,
					{ ...claimedRun, latestSequence: secondCall.latestSequence },
					{ taskName: "fetch-quote", input: "SKU-1", callOrdinal: 0 }
				)
			);

			const run = await service.getWorkflowRunById(context, claimedRun.runId, undefined);
			expect(run.nextTaskCallOrdinal).toBe(2);
			expect(Object.values(run.tasks).flat()).toEqual([
				expect.objectContaining({ id: firstCall.taskInfo.id }),
				expect.objectContaining({ id: secondCall.taskInfo.id }),
			]);

			// Complete call 0 and discard call 1: nextTaskCallOrdinal derives from live tasks so call 1 can be reused.
			await taskStateMachine.transitionState(context, {
				id: firstCall.taskInfo.id,
				workflowRunId: claimedRun.runId,
				expectedWorkflowRunRevision: claimedRun.revisionWhenClaimed,
				sequence: firstCall.latestSequence + 1,
				attempts: 1,
				state: { status: "completed", output: undefined, definitionOutputCodecApplied: false },
			});
			await repos.transaction((txRepos) =>
				discardStaleTasks([{ id: claimedRun.runId, revision: claimedRun.revisionWhenClaimed }], ["running"], txRepos)
			);

			const runAfterDiscard = await service.getWorkflowRunById(context, claimedRun.runId, undefined);
			expect(runAfterDiscard.nextTaskCallOrdinal).toBe(1);
			expect(Object.values(runAfterDiscard.tasks).flat()).toEqual([
				expect.objectContaining({ id: firstCall.taskInfo.id }),
			]);
		}));

	test("preserves task order and advances nextTaskCallOrdinal across numbered, omitted, and numbered task creates", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const deps = { namespaceRequestContext: context, repos, publisher };
			const claimedRun = await seedClaimedRun(deps);
			const { service } = createService(repos);

			// Mint in reverse ULID timestamp order so ordering depends on callOrdinal rather than id.
			const firstCall = await withFakeClock(3_000_000, () =>
				seedRunningTaskOnRun(deps, claimedRun, { taskName: "fetch-quote", input: "SKU-1", callOrdinal: 0 })
			);
			const omittedOrdinalCall = await withFakeClock(2_000_000, () =>
				seedRunningTaskOnRun(
					deps,
					{ ...claimedRun, latestSequence: firstCall.latestSequence },
					{ taskName: "fetch-quote", input: "SKU-1" }
				)
			);

			const runBeforeThirdCall = await service.getWorkflowRunById(context, claimedRun.runId, undefined);
			expect(runBeforeThirdCall.nextTaskCallOrdinal).toBe(2);

			const thirdCall = await withFakeClock(1_000_000, () =>
				seedRunningTaskOnRun(
					deps,
					{ ...claimedRun, latestSequence: omittedOrdinalCall.latestSequence },
					{ taskName: "fetch-quote", input: "SKU-1", callOrdinal: runBeforeThirdCall.nextTaskCallOrdinal }
				)
			);

			const run = await service.getWorkflowRunById(context, claimedRun.runId, undefined);
			expect(run.nextTaskCallOrdinal).toBe(3);
			expect(Object.values(run.tasks).flat()).toEqual([
				expect.objectContaining({ id: firstCall.taskInfo.id }),
				expect.objectContaining({ id: omittedOrdinalCall.taskInfo.id }),
				expect.objectContaining({ id: thirdCall.taskInfo.id }),
			]);
		}));

	test("returns a child's reference id only when the child was started with one", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parent = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });

			const { service } = createService(repos);
			const childInput = { orderId: "order-9" };
			const childRequest = {
				name: parent.workflowName,
				versionId: parent.workflowVersionId,
				input: asOpaquePayload(childInput),
				inputHash: { value: hashInput(childInput) },
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
			};
			const referencedChildRunId = await service.createWorkflowRun(context, {
				...childRequest,
				parent: { workflowRunId: parent.runId, expectedRevision: parent.revisionWhenClaimed, sequence: 1 },
				options: { reference: { id: "user-42" } },
			});
			const unreferencedChildRunId = await service.createWorkflowRun(context, {
				...childRequest,
				parent: { workflowRunId: parent.runId, expectedRevision: parent.revisionWhenClaimed, sequence: 2 },
			});

			const parentRun = await service.getWorkflowRunById(context, parent.runId, undefined);

			const childRunById = new Map(
				Object.values(parentRun.childWorkflowRuns)
					.flat()
					.map((childRun) => [childRun.id, childRun])
			);
			expect(childRunById.size).toBe(2);
			expect(childRunById.get(referencedChildRunId)).toEqual(expect.objectContaining({ referenceId: "user-42" }));
			expect(childRunById.get(unreferencedChildRunId)).not.toHaveProperty("referenceId");
		}));
});

describe("WorkflowRunService hasTerminated", () => {
	test("throws not found for an unknown run or a run in another namespace", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { service } = createService(repos);
			const { runId } = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const otherNamespaceContext = namespaceRequestContextFactory.build();

			await expect(service.hasTerminated(context, ulid())).rejects.toThrow(NotFoundError);
			await expect(service.hasTerminated(otherNamespaceContext, runId)).rejects.toThrow(NotFoundError);
		}));

	test("a running run has not terminated", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { service } = createService(repos);
			const { runId } = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });

			expect(await service.hasTerminated(context, runId)).toEqual({ terminated: false });
		}));

	Object.entries({
		completed: (context, stateMachine, seed) =>
			stateMachine.transitionState(context, {
				type: "optimistic",
				id: seed.runId,
				state: {
					status: "completed",
					output: asOpaquePayload({ receiptId: "rcp-3" }),
					definitionOutputCodecApplied: false,
				},
				expectedRevision: seed.revisionWhenClaimed,
			}),
		failed: (context, stateMachine, seed) =>
			stateMachine.transitionState(context, {
				type: "optimistic",
				id: seed.runId,
				state: { status: "failed", cause: "self", error: { name: "Error", message: "inventory service unavailable" } },
				expectedRevision: seed.revisionWhenClaimed,
			}),
		cancelled: (context, stateMachine, seed) =>
			stateMachine.transitionState(context, { type: "pessimistic", id: seed.runId, state: { status: "cancelled" } }),
	} satisfies Record<
		TerminalWorkflowRunStatus,
		(
			context: NamespaceRequestContext,
			stateMachine: WorkflowRunStateMachine,
			seed: { runId: string; revisionWhenClaimed: number }
		) => Promise<WorkflowRunTransitionStateResponseV1>
	>).forEach(([status, terminateRun]) => {
		test(`a ${status} run has terminated`, () =>
			withHarness(async ({ context, repos, publisher }) => {
				const { service, stateMachine } = createService(repos);
				const seed = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
				await terminateRun(context, stateMachine, seed);

				expect(await service.hasTerminated(context, seed.runId)).toEqual({ terminated: true });
			}));
	});

	test("a task reaching a terminal status does not say its run is terminated", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { service } = createService(repos);
			const { runId } = await seedCompletedTask({ namespaceRequestContext: context, repos, publisher });

			expect(await service.hasTerminated(context, runId)).toEqual({ terminated: false });
		}));
});

describe("WorkflowRunService cancelByIds", () => {
	test("cancels a claimed run with reason Cancelled", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed, attemptsWhenClaimed } = await seedClaimedRun({
				namespaceRequestContext: context,
				repos,
				publisher,
			});

			const { service } = createService(repos);
			const result = await service.cancelByIds(context, { ids: [runId] });
			expect(result).toEqual({ cancelledIds: [runId] });

			const run = await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: runId });
			expect(run).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({
						id: runId,
						status: "cancelled",
						revision: revisionWhenClaimed + 1,
						attempts: attemptsWhenClaimed,
					}),
					state: { status: "cancelled" },
				})
			);
		}));

	test("cancelling a claimed run deletes its outbox row", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId } = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });

			expect(
				await repos.workflowRunOutbox.getByWorkflowRunId({ namespaceId: context.namespaceId, workflowRunId: runId })
			).toEqual(expect.objectContaining({ workflowRunId: runId }));

			const { service } = createService(repos);
			await service.cancelByIds(context, { ids: [runId] });

			expect(
				await repos.workflowRunOutbox.getByWorkflowRunId({ namespaceId: context.namespaceId, workflowRunId: runId })
			).toBeNull();
		}));

	test("an empty ids request cancels nothing", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed } = await seedClaimedRun({
				namespaceRequestContext: context,
				repos,
				publisher,
			});

			const { service } = createService(repos);
			expect(await service.cancelByIds(context, { ids: [] })).toEqual({ cancelledIds: [] });

			const run = await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: runId });
			expect(run).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({ id: runId, status: "running", revision: revisionWhenClaimed }),
				})
			);
		}));

	test("cancelling a sleeping run cancels its active sleep", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed } = await seedClaimedRun({
				namespaceRequestContext: context,
				repos,
				publisher,
			});

			const { service, stateMachine } = createService(repos);
			await stateMachine.transitionState(context, {
				type: "optimistic",
				id: runId,
				state: { status: "sleeping", durationMs: 60_000 },
				expectedRevision: revisionWhenClaimed,
			});

			const cancelledAt = Date.now();
			const result = await withFakeClock(cancelledAt, () => service.cancelByIds(context, { ids: [runId] }));
			expect(result).toEqual({ cancelledIds: [runId] });

			const run = await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: runId });
			expect(run).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({
						id: runId,
						status: "cancelled",
					}),
					state: { status: "cancelled" },
				})
			);

			const sleeps = await repos.sleep.listByWorkflowRunId(runId);
			expect(sleeps).toEqual([expect.objectContaining({ status: "cancelled", cancelledAt })]);
		}));

	test("cancelling a child writes the terminal wait row", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parent = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const child = await seedClaimedRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ parent: { workflowRunId: parent.runId, expectedRevision: parent.revisionWhenClaimed, sequence: 1 } }
			);

			const { service } = createService(repos);
			await service.cancelByIds(context, { ids: [child.runId] });

			expect(await repos.terminalChildRunSignalOrWaitTimeout.listByParentRunIdWithChildState(parent.runId)).toEqual([
				expect.objectContaining({
					parentWorkflowRunId: parent.runId,
					childWorkflowRunId: child.runId,
					type: "terminal_child_run_signal",
					childWorkflowRunState: { status: "cancelled" },
				}),
			]);
		}));

	test("cancelling a child bumps its parent's signal sequence", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parent = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const child = await seedClaimedRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ parent: { workflowRunId: parent.runId, expectedRevision: parent.revisionWhenClaimed, sequence: 1 } }
			);

			const { service } = createService(repos);
			await service.cancelByIds(context, { ids: [child.runId] });

			const parentRecord = await repos.workflowRun.getByIdWithState({
				namespaceId: context.namespaceId,
				id: parent.runId,
			});
			expect(parentRecord).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({
						id: parent.runId,
						revision: parent.revisionWhenClaimed,
						signalSequence: 1,
					}),
					state: { status: "running" },
				})
			);
		}));

	test("cancelling two children together bumps their parent once", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parent = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const firstChild = await seedClaimedRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ parent: { workflowRunId: parent.runId, expectedRevision: parent.revisionWhenClaimed, sequence: 1 } }
			);
			const secondChild = await seedClaimedRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ parent: { workflowRunId: parent.runId, expectedRevision: parent.revisionWhenClaimed, sequence: 2 } }
			);

			const { service } = createService(repos);
			await service.cancelByIds(context, { ids: [firstChild.runId, secondChild.runId] });

			const parentRecord = await repos.workflowRun.getByIdWithState({
				namespaceId: context.namespaceId,
				id: parent.runId,
			});
			expect(parentRecord).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({
						id: parent.runId,
						revision: parent.revisionWhenClaimed,
						signalSequence: 1,
					}),
					state: { status: "running" },
				})
			);
			// Both siblings were delivered by the one bump, so their rows share its stamp.
			// The bulk cancellation decides which child's row is written first, so the set
			// is compared sorted rather than in listing order.
			const waitRows = await repos.terminalChildRunSignalOrWaitTimeout.listByParentRunIdWithChildState(parent.runId);
			expect(
				waitRows
					.map((row) => ({
						childWorkflowRunId: row.childWorkflowRunId,
						type: row.type,
						signalSequence: row.signalSequence,
					}))
					.sort((a, b) => (a.childWorkflowRunId < b.childWorkflowRunId ? -1 : 1))
			).toEqual(
				[
					{ childWorkflowRunId: firstChild.runId, type: "terminal_child_run_signal" as const, signalSequence: 1 },
					{ childWorkflowRunId: secondChild.runId, type: "terminal_child_run_signal" as const, signalSequence: 1 },
				].sort((a, b) => (a.childWorkflowRunId < b.childWorkflowRunId ? -1 : 1))
			);
		}));

	test("cancelling a child adds the woken parent's timer to the priority queue", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parent = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const child = await seedClaimedRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ parent: { workflowRunId: parent.runId, expectedRevision: parent.revisionWhenClaimed, sequence: 1 } }
			);

			const timerPriorityQueue = createTimerPriorityQueue();
			const { service, stateMachine } = createService(
				repos,
				createTestImminentTimerQueue({ timerPriorityQueue, lookaheadWindowMs: 30_000 })
			);
			await stateMachine.transitionState(context, {
				type: "optimistic",
				id: parent.runId,
				state: { status: "awaiting_child_workflow", childWorkflowRunId: child.runId },
				expectedRevision: parent.revisionWhenClaimed,
				expectedSignalSequence: 0,
			});

			const cancelledAt = Date.now();
			await withFakeClock(cancelledAt, () => service.cancelByIds(context, { ids: [child.runId] }));

			expect(await timerPriorityQueue.popDue({ maxRank: Number.MAX_SAFE_INTEGER, limit: 10 })).toEqual([
				{ type: "scheduled", id: parent.runId, rank: computeRank({ dueAt: cancelledAt }) },
			]);
		}));

	test("cancelling a child wakes a parent waiting on it", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parent = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const child = await seedClaimedRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ parent: { workflowRunId: parent.runId, expectedRevision: parent.revisionWhenClaimed, sequence: 1 } }
			);

			const { service, stateMachine } = createService(repos);
			const suspendedParent = await stateMachine.transitionState(context, {
				type: "optimistic",
				id: parent.runId,
				state: {
					status: "awaiting_child_workflow",
					childWorkflowRunId: child.runId,
				},
				expectedRevision: parent.revisionWhenClaimed,
				expectedSignalSequence: 0,
			});

			const cancelledAt = Date.now();
			await withFakeClock(cancelledAt, () => service.cancelByIds(context, { ids: [child.runId] }));

			const parentRun = await repos.workflowRun.getByIdWithState({
				namespaceId: context.namespaceId,
				id: parent.runId,
			});
			expect(parentRun).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({
						id: parent.runId,
						status: "scheduled",
						revision: suspendedParent.revision + 1,
						signalSequence: 1,
					}),
					state: { status: "scheduled", reason: "child_workflow", scheduledAt: cancelledAt },
				})
			);
		}));

	Object.entries({
		cancelled: (context, stateMachine, seed) =>
			stateMachine.transitionState(context, {
				type: "pessimistic",
				id: seed.runId,
				state: { status: "cancelled" },
			}),
		completed: (context, stateMachine, seed) =>
			stateMachine.transitionState(context, {
				type: "optimistic",
				id: seed.runId,
				state: { status: "completed", output: asOpaquePayload("receipt-9"), definitionOutputCodecApplied: false },
				expectedRevision: seed.revisionWhenClaimed,
			}),
		failed: (context, stateMachine, seed) =>
			stateMachine.transitionState(context, {
				type: "optimistic",
				id: seed.runId,
				state: { status: "failed", cause: "self", error: { name: "Error", message: "boom" } },
				expectedRevision: seed.revisionWhenClaimed,
			}),
	} satisfies Record<
		TerminalWorkflowRunStatus,
		(
			context: NamespaceRequestContext,
			stateMachine: WorkflowRunStateMachine,
			seed: { runId: string; revisionWhenClaimed: number }
		) => Promise<WorkflowRunTransitionStateResponseV1>
	>).forEach(([status, terminateRun]) => {
		test(`does not cancel a ${status} run`, () =>
			withHarness(async ({ context, repos, publisher }) => {
				const terminalRunSeed = await seedClaimedRun({
					namespaceRequestContext: context,
					repos,
					publisher,
				});
				const { service, stateMachine } = createService(repos);
				const terminal = await terminateRun(context, stateMachine, terminalRunSeed);

				const { runId: cancellableRunId } = await seedClaimedRun({
					namespaceRequestContext: context,
					repos,
					publisher,
				});

				const result = await service.cancelByIds(context, { ids: [terminalRunSeed.runId, cancellableRunId] });
				expect(result).toEqual({ cancelledIds: [cancellableRunId] });

				const terminalRun = await repos.workflowRun.getByIdWithState({
					namespaceId: context.namespaceId,
					id: terminalRunSeed.runId,
				});
				expect(terminalRun).toEqual(
					expect.objectContaining({
						run: expect.objectContaining({
							id: terminalRunSeed.runId,
							status,
							revision: terminal.revision,
						}),
						state: terminal.state,
					})
				);
			}));
	});

	test("does not cancel a run from another namespace", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const otherNamespaceContext = namespaceRequestContextFactory.build({ namespaceId: "other-ns" as NamespaceId });
			const foreignRunSeed = await seedClaimedRun({
				namespaceRequestContext: otherNamespaceContext,
				repos,
				publisher,
			});

			const { service } = createService(repos);
			expect(await service.cancelByIds(context, { ids: [foreignRunSeed.runId] })).toEqual({ cancelledIds: [] });

			const foreignRun = await repos.workflowRun.getByIdWithState({
				namespaceId: otherNamespaceContext.namespaceId,
				id: foreignRunSeed.runId,
			});
			expect(foreignRun).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({
						id: foreignRunSeed.runId,
						status: "running",
						revision: foreignRunSeed.revisionWhenClaimed,
					}),
				})
			);
		}));

	test("cancelling a run discards its running task", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed } = await seedClaimedRun({
				namespaceRequestContext: context,
				repos,
				publisher,
			});

			const taskStateMachine = createTaskStateMachine({ repos });
			const taskInput = { amountCents: 1250 };
			const taskInfo = await taskStateMachine.transitionState(context, {
				type: "create",
				workflowRunId: runId,
				expectedWorkflowRunRevision: revisionWhenClaimed,
				sequence: 1,
				taskName: "charge-card",
				input: asOpaquePayload(taskInput),
				inputHash: hashInput(taskInput),
			});

			expect(await repos.task.listByWorkflowRunIdsAndStatuses(runId, ["discarded"])).toEqual([]);
			const runningTasks = await repos.task.listByWorkflowRunIdsAndStatuses(runId, ["running"]);
			expect(runningTasks).toEqual([expect.objectContaining({ id: taskInfo.id, workflowRunId: runId })]);

			const { service } = createService(repos);
			await service.cancelByIds(context, { ids: [runId] });

			expect(await repos.task.listByWorkflowRunIdsAndStatuses(runId, ["running"])).toEqual([]);
			const discardedTasks = await repos.task.listByWorkflowRunIdsAndStatuses(runId, ["discarded"]);
			expect(discardedTasks).toEqual([expect.objectContaining({ id: taskInfo.id, workflowRunId: runId })]);
		}));

	test("does not create a child when the parent revision is stale", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parent = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });

			// A running → running transition moves only the revision
			const { service, stateMachine } = createService(repos);
			await stateMachine.transitionState(context, {
				type: "optimistic",
				id: parent.runId,
				state: { status: "running" },
				expectedRevision: parent.revisionWhenClaimed,
			});

			const childInput = { orderId: "order-9" };
			await expect(
				service.createWorkflowRun(context, {
					name: parent.workflowName,
					versionId: parent.workflowVersionId,
					input: asOpaquePayload(childInput),
					inputHash: { value: hashInput(childInput) },
					clientHasherApplied: false,
					clientCodecApplied: false,
					definitionInputCodecApplied: false,
					parent: { workflowRunId: parent.runId, expectedRevision: parent.revisionWhenClaimed, sequence: 1 },
				})
			).rejects.toThrow(WorkflowRunRevisionConflictError);

			expect(await repos.workflowRun.getChildRuns({ namespaceId: context.namespaceId, id: parent.runId })).toEqual([]);
		}));

	test("cancelling a parent with a live child schedules the cancel-child-runs workflow", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parent = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });

			const { service } = createService(repos);
			const childInput = { orderId: "order-9" };
			const childRunId = await service.createWorkflowRun(context, {
				name: parent.workflowName,
				versionId: parent.workflowVersionId,
				input: asOpaquePayload(childInput),
				inputHash: { value: hashInput(childInput) },
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
				parent: { workflowRunId: parent.runId, expectedRevision: parent.revisionWhenClaimed, sequence: 1 },
			});

			await service.cancelByIds(context, { ids: [parent.runId] });

			// The child is not cancelled inline: a system workflow run is scheduled to cascade the
			// cancellation, and the child stays untouched until that run executes.
			const scheduledRuns = await repos.workflowRun.listByFilters(
				{ namespaceId: context.namespaceId, status: "scheduled" },
				{ limit: 10 },
				{
					order: "asc",
				}
			);
			// The list is ordered by id. The child and the cascade run can be created in the same
			// millisecond, and their ids then order at random, so both sides are sorted by name.
			const orderByName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : 1);
			expect([...scheduledRuns].sort(orderByName)).toEqual(
				[
					{ id: childRunId, status: "scheduled", name: parent.workflowName },
					{ status: "scheduled", name: "cancel-child-runs" },
				]
					.sort(orderByName)
					.map((scheduledRun) => expect.objectContaining(scheduledRun))
			);

			const cascadeRuns = scheduledRuns.filter((row) => row.name === "cancel-child-runs");
			expect(
				await Promise.all(cascadeRuns.map((row) => service.getWorkflowRunById(context, row.id, undefined)))
			).toEqual([expect.objectContaining({ name: "cancel-child-runs", clientCodecApplied: false })]);
		}));
});

describe("WorkflowRunService listWorkflowRunTransitions", () => {
	test("lists a task's transitions with their sequences and stored states", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed, taskInfo, latestSequence } = await seedRunningTask({
				namespaceRequestContext: context,
				repos,
				publisher,
			});

			const taskStateMachine = createTaskStateMachine({ repos });
			await taskStateMachine.transitionState(context, {
				type: "retry",
				workflowRunId: runId,
				expectedWorkflowRunRevision: revisionWhenClaimed,
				sequence: latestSequence + 1,
				id: taskInfo.id,
				attempts: 2,
			});

			const { service } = createService(repos);
			const { transitions } = await service.listWorkflowRunTransitions(context, {
				id: runId,
				sort: { order: "asc" },
			});
			const taskTransitions = transitions.filter((transition) => transition.type === "task");
			expect(taskTransitions).toEqual([
				{
					id: expect.any(String),
					createdAt: expect.any(Number),
					type: "task",
					attempt: 1,
					revision: revisionWhenClaimed,
					sequence: latestSequence,
					taskId: taskInfo.id,
					taskState: { status: "running" },
				},
				{
					id: expect.any(String),
					createdAt: expect.any(Number),
					type: "task",
					attempt: 2,
					revision: revisionWhenClaimed,
					sequence: latestSequence + 1,
					taskId: taskInfo.id,
					taskState: { status: "running" },
				},
			]);
		}));

	test("returns a next cursor only while more transitions remain", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, taskInfo } = await seedRunningTask({ namespaceRequestContext: context, repos, publisher });

			const { service } = createService(repos);
			const run = await service.getWorkflowRunById(context, runId, undefined);
			const firstPage = await service.listWorkflowRunTransitions(context, {
				id: runId,
				limit: 3,
				sort: { order: "asc" },
			});
			const secondPage = await service.listWorkflowRunTransitions(context, {
				id: runId,
				limit: 1,
				cursor: { id: run.stateTransitionId },
				sort: { order: "asc" },
			});

			expect(firstPage).toEqual({
				transitions: [
					expect.objectContaining({ type: "workflow_run", state: expect.objectContaining({ status: "scheduled" }) }),
					expect.objectContaining({ type: "workflow_run", state: expect.objectContaining({ status: "queued" }) }),
					expect.objectContaining({ id: run.stateTransitionId, type: "workflow_run", state: { status: "running" } }),
				],
				nextCursor: { id: run.stateTransitionId },
			});
			expect(secondPage).toEqual({
				transitions: [expect.objectContaining({ type: "task", taskId: taskInfo.id, taskState: { status: "running" } })],
			});
		}));

	test("refuses a cursor that is not one of the run's transitions", () =>
		withHarness(async ({ context, repos }) => {
			const { runId } = await seedScheduledRun({ repos, namespaceRequestContext: context });
			const { runId: otherRunId } = await seedScheduledRun({ repos, namespaceRequestContext: context });

			const { service } = createService(repos);
			const otherRun = await service.getWorkflowRunById(context, otherRunId, undefined);

			await expect(
				service.listWorkflowRunTransitions(context, { id: runId, cursor: { id: otherRun.stateTransitionId } })
			).rejects.toThrow(NotFoundError);
		}));

	test("lists each run transition with the revision it produced", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed } = await seedClaimedRun({
				namespaceRequestContext: context,
				repos,
				publisher,
			});

			const { service } = createService(repos);
			const { transitions } = await service.listWorkflowRunTransitions(context, {
				id: runId,
				sort: { order: "asc" },
			});

			expect(transitions).toEqual([
				expect.objectContaining({
					type: "workflow_run",
					revision: 0,
					state: expect.objectContaining({ status: "scheduled" }),
				}),
				expect.objectContaining({
					type: "workflow_run",
					revision: 1,
					state: expect.objectContaining({ status: "queued" }),
				}),
				expect.objectContaining({ type: "workflow_run", revision: revisionWhenClaimed, state: { status: "running" } }),
			]);
		}));
});

describe("WorkflowRunService createWorkflowRun reference matching", () => {
	test("returns the existing run when the stored hash is the current value", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const input = { orderId: "order-1" };
			const inputHash = hashInput(input);
			const request = {
				name: "checkout",
				versionId: "v1",
				input: asOpaquePayload(input),
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
				inputHash: { value: inputHash },
				options: { reference: { id: "order-ref-1" } },
			};

			const runId = await service.createWorkflowRun(context, request);

			expect(await service.createWorkflowRun(context, request)).toBe(runId);
		}));

	test("returns the existing run when the stored hash is a deprecated value", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const input = { orderId: "order-1" };
			const previousHash = "previous-hash";
			const currentHash = hashInput(input);
			const options = { reference: { id: "order-ref-1" } };

			const runId = await service.createWorkflowRun(context, {
				name: "checkout",
				versionId: "v1",
				input: asOpaquePayload(input),
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
				inputHash: { value: previousHash },
				options,
			});

			const matchedRunId = await service.createWorkflowRun(context, {
				name: "checkout",
				versionId: "v1",
				input: asOpaquePayload(input),
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
				inputHash: { value: currentHash, deprecatedValues: [previousHash] },
				options,
			});

			expect(matchedRunId).toBe(runId);
		}));

	test("returns the existing run when the stored hash is the announced value", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const input = { orderId: "order-1" };
			const announcedHash = "announced-hash";
			const options = { reference: { id: "order-ref-1" } };

			// Stored by a client already writing under the announced key.
			const runId = await service.createWorkflowRun(context, {
				name: "checkout",
				versionId: "v1",
				input: asOpaquePayload(input),
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
				inputHash: { value: announcedHash },
				options,
			});

			// Retried by a client that only recognises that key so far.
			const matchedRunId = await service.createWorkflowRun(context, {
				name: "checkout",
				versionId: "v1",
				input: asOpaquePayload(input),
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
				inputHash: { value: hashInput(input), nextValues: [announcedHash] },
				options,
			});

			expect(matchedRunId).toBe(runId);
		}));

	test("rejects when the stored hash is neither the current value nor a deprecated value", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const input = { orderId: "order-1" };
			const options = { reference: { id: "order-ref-1" } };

			await service.createWorkflowRun(context, {
				name: "checkout",
				versionId: "v1",
				input: asOpaquePayload(input),
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
				inputHash: { value: "previous-hash" },
				options,
			});

			await expect(
				service.createWorkflowRun(context, {
					name: "checkout",
					versionId: "v1",
					input: asOpaquePayload(input),
					clientHasherApplied: false,
					clientCodecApplied: false,
					definitionInputCodecApplied: false,
					inputHash: { value: hashInput(input) },
					options,
				})
			).rejects.toThrow(WorkflowRunReferenceConflictError);
		}));

	test("returns the run that another request creates under the same reference id at the same moment", () =>
		withHarness(async ({ context, repos }) =>
			withRepos(async (secondaryRepos) => {
				const input = { orderId: "order-1" };
				const request = {
					name: "checkout",
					versionId: "v1",
					input: asOpaquePayload(input),
					clientHasherApplied: false,
					clientCodecApplied: false,
					definitionInputCodecApplied: false,
					inputHash: { value: hashInput(input) },
					options: { reference: { id: "order-ref-1" } },
				};
				// The workflow already exists. With a new one, the second create would wait for the
				// first to commit while recording the workflow.
				await createService(repos).service.createWorkflowRun(context, { ...request, options: undefined });

				const primaryInsertedRun = createBinaryLatch();
				const commitPrimary = createBinaryLatch();
				const { service: primaryService } = createService({
					...repos,
					transaction: (fn) =>
						repos.transaction(async (txRepos) => {
							const result = await fn(txRepos);
							primaryInsertedRun.signal();
							await commitPrimary.wait();
							return result;
						}),
				});
				const { service: secondaryService } = createService(secondaryRepos);

				// The first create inserts its run and stays open (uncommitted) until released.
				const primaryCreate = primaryService.createWorkflowRun(context, request);
				await primaryInsertedRun.wait();

				const secondaryCreate = secondaryService.createWorkflowRun(context, request);
				// The second create cannot answer while the first is open: the first may still roll back.
				expect(await settleWithin(secondaryCreate, 100)).toBe(false);

				commitPrimary.signal();
				const [primaryRunId, secondaryRunId] = await Promise.all([primaryCreate, secondaryCreate]);
				expect(secondaryRunId).toBe(primaryRunId);
			})
		));
});

describe("WorkflowRunService createWorkflowRun attributes", () => {
	const input = { orderId: "order-1" };
	const request = {
		name: "checkout",
		versionId: "v1",
		input: asOpaquePayload(input),
		inputHash: { value: hashInput(input) },
		clientHasherApplied: false,
		clientCodecApplied: false,
		definitionInputCodecApplied: false,
	};

	test("creates the run with its attributes", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const deps = { namespaceRequestContext: context, repos };
			await seedActiveAttribute(deps, { name: "customer", type: "string" });
			await seedActiveAttribute(deps, { name: "reviewed", type: "boolean" });

			const runId = await service.createWorkflowRun(context, {
				...request,
				attributes: [
					{ name: "reviewed", value: false },
					{ name: "customer", value: "abc" },
				],
			});

			expect(await createWorkflowRunAttributeService({ repos }).getAttributes(context, runId)).toEqual([
				{ name: "customer", type: "string", value: "abc" },
				{ name: "reviewed", type: "boolean", value: false },
			]);
		}));

	test("creates no run when an attribute is rejected", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			await seedInactiveAttribute({ namespaceRequestContext: context, repos }, { name: "customer", type: "string" });

			await expect(
				service.createWorkflowRun(context, { ...request, attributes: [{ name: "customer", value: "abc" }] })
			).rejects.toMatchObject({
				code: "ATTRIBUTES_REJECTED",
				message: "Attributes were rejected: customer is inactive",
			});

			expect(await service.listWorkflowRuns(context, {})).toEqual({ runs: [] });
		}));

	test("returns an existing run with its attributes unchanged, even when one has been deactivated since", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			await seedActiveAttribute({ namespaceRequestContext: context, repos }, { name: "customer", type: "string" });
			const referencedRequest = { ...request, options: { reference: { id: "order-ref-1" } } };
			const existingRunId = await service.createWorkflowRun(context, {
				...referencedRequest,
				attributes: [{ name: "customer", value: "abc" }],
			});
			await createAttributeService({ repos }).deactivateAttribute(context, "customer");

			const runId = await service.createWorkflowRun(context, {
				...referencedRequest,
				attributes: [{ name: "customer", value: "xyz" }],
			});

			expect(runId).toBe(existingRunId);
			expect(await createWorkflowRunAttributeService({ repos }).getAttributes(context, runId)).toEqual([
				{ name: "customer", type: "string", value: "abc" },
			]);
		}));

	test("does not give a child its parent's attributes", () =>
		withHarness(async ({ context, publisher, repos }) => {
			const { service } = createService(repos);
			const deps = { namespaceRequestContext: context, repos };
			await seedActiveAttribute(deps, { name: "customer", type: "string" });
			await seedActiveAttribute(deps, { name: "region", type: "string" });
			const parentRun = await seedClaimedRun({ ...deps, publisher });
			const workflowRunAttributeService = createWorkflowRunAttributeService({ repos });
			await workflowRunAttributeService.setAttributes(context, {
				id: parentRun.runId,
				attributes: [{ name: "customer", value: "abc" }],
			});

			const childRunId = await service.createWorkflowRun(context, {
				...request,
				parent: { workflowRunId: parentRun.runId, expectedRevision: parentRun.revisionWhenClaimed, sequence: 1 },
				attributes: [{ name: "region", value: "eu" }],
			});

			expect(await workflowRunAttributeService.getAttributes(context, childRunId)).toEqual([
				{ name: "region", type: "string", value: "eu" },
			]);
		}));
});

describe("WorkflowRunService listWorkflowRuns", () => {
	test("pages through the runs newest first, with no next cursor on a last page that is full", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const deps = { namespaceRequestContext: context, repos };
			const base = Date.now();
			const firstRun = await withFakeClock(base, () => seedScheduledRun(deps));
			const secondRun = await withFakeClock(base + 1, () => seedScheduledRun(deps));
			const thirdRun = await withFakeClock(base + 2, () => seedScheduledRun(deps));
			const fourthRun = await withFakeClock(base + 3, () => seedScheduledRun(deps));

			expect(await service.listWorkflowRuns(context, { limit: 2 })).toEqual({
				runs: [expect.objectContaining({ id: fourthRun.runId }), expect.objectContaining({ id: thirdRun.runId })],
				nextCursor: { id: thirdRun.runId },
			});
			expect(await service.listWorkflowRuns(context, { limit: 2, cursor: { id: thirdRun.runId } })).toEqual({
				runs: [expect.objectContaining({ id: secondRun.runId }), expect.objectContaining({ id: firstRun.runId })],
			});
		}));

	test("lists only the runs of the given workflow version", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const input = { orderId: "order-1" };
			const checkoutRequest = {
				name: "checkout",
				input: asOpaquePayload(input),
				inputHash: { value: hashInput(input) },
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
			};
			const firstVersionRunId = await service.createWorkflowRun(context, { ...checkoutRequest, versionId: "v1" });
			await service.createWorkflowRun(context, { ...checkoutRequest, versionId: "v2" });

			expect(
				await service.listWorkflowRuns(context, {
					filters: { workflow: { name: "checkout", source: "user", versionId: "v1" } },
				})
			).toEqual({ runs: [expect.objectContaining({ id: firstVersionRunId })] });
		}));

	test("lists no runs for a workflow version that does not exist", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const input = { orderId: "order-1" };
			await service.createWorkflowRun(context, {
				name: "checkout",
				versionId: "v1",
				input: asOpaquePayload(input),
				inputHash: { value: hashInput(input) },
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
			});
			const absentVersionId = ulid();

			expect(
				await service.listWorkflowRuns(context, {
					filters: { workflow: { name: "checkout", source: "user", versionId: absentVersionId } },
				})
			).toEqual({ runs: [] });
		}));
});

describe("WorkflowRunService listWorkflowRuns attributes", () => {
	test("lists only the runs that match every attribute, newest first", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const deps = { namespaceRequestContext: context, repos };
			await seedActiveAttribute(deps, { name: "customer", type: "string" });
			await seedActiveAttribute(deps, { name: "region", type: "string" });
			await seedActiveAttribute(deps, { name: "reviewed", type: "boolean" });
			const base = Date.now();
			const seedRunAt = async (timestampMs: number, attributes: AttributeEntry[]) => {
				const { runId } = await withFakeClock(timestampMs, () => seedScheduledRun(deps));
				await createWorkflowRunAttributeService({ repos }).setAttributes(context, { id: runId, attributes });
				return runId;
			};
			const customer = { name: "customer", value: "abc" };
			const region = { name: "region", value: "eu" };
			const reviewed = { name: "reviewed", value: true };
			const olderMatchingRunId = await seedRunAt(base, [customer, region, reviewed]);
			const newerMatchingRunId = await seedRunAt(base + 1, [customer, region, reviewed]);
			const unreviewedRunId = await seedRunAt(base + 2, [customer, region, { name: "reviewed", value: false }]);
			const regionlessRunId = await seedRunAt(base + 3, [customer, reviewed]);
			await seedRunAt(base + 4, [{ name: "customer", value: "xyz" }, region, reviewed]);
			await seedScheduledRun(deps);

			expect(await service.listWorkflowRuns(context, { filters: { attributes: [customer] } })).toEqual({
				runs: [
					expect.objectContaining({ id: regionlessRunId }),
					expect.objectContaining({ id: unreviewedRunId }),
					expect.objectContaining({ id: newerMatchingRunId }),
					expect.objectContaining({ id: olderMatchingRunId }),
				],
			});
			expect(
				await service.listWorkflowRuns(context, { filters: { attributes: [reviewed, customer, region] } })
			).toEqual({
				runs: [
					expect.objectContaining({ id: newerMatchingRunId }),
					expect.objectContaining({ id: olderMatchingRunId }),
				],
			});
			expect(
				await service.listWorkflowRuns(context, { filters: { attributes: [{ name: "reviewed", value: false }] } })
			).toEqual({ runs: [expect.objectContaining({ id: unreviewedRunId })] });
		}));

	test("combines attributes with the status and workflow filters", () =>
		withHarness(async ({ context, publisher, repos }) => {
			const { service } = createService(repos);
			const deps = { namespaceRequestContext: context, repos };
			await seedActiveAttribute(deps, { name: "customer", type: "string" });
			const attributes = [{ name: "customer", value: "abc" }];
			const workflowRunAttributeService = createWorkflowRunAttributeService({ repos });
			const { runId: completedRunId } = await seedCompletedRun({ ...deps, publisher });
			await workflowRunAttributeService.setAttributes(context, { id: completedRunId, attributes });
			await seedCompletedRun({ ...deps, publisher });
			const { runId: scheduledRunId } = await seedScheduledRun(deps);
			await workflowRunAttributeService.setAttributes(context, { id: scheduledRunId, attributes });
			const input = { orderId: "order-1" };
			const checkoutRequest = {
				name: "checkout",
				versionId: "v1",
				input: asOpaquePayload(input),
				inputHash: { value: hashInput(input) },
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
			};
			const checkoutRunId = await service.createWorkflowRun(context, { ...checkoutRequest, attributes });
			await service.createWorkflowRun(context, checkoutRequest);

			expect(await service.listWorkflowRuns(context, { filters: { attributes, status: "completed" } })).toEqual({
				runs: [expect.objectContaining({ id: completedRunId })],
			});
			expect(
				await service.listWorkflowRuns(context, {
					filters: { attributes, workflow: { name: "checkout", source: "user", versionId: "v1" } },
				})
			).toEqual({ runs: [expect.objectContaining({ id: checkoutRunId })] });
		}));

	test("does not list a run of another namespace that has the same attribute and value", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const attributes = [{ name: "customer", value: "abc" }];
			const runIds: string[] = [];
			for (const namespaceRequestContext of [context, namespaceRequestContextFactory.build()]) {
				const deps = { namespaceRequestContext, repos };
				await seedActiveAttribute(deps, { name: "customer", type: "string" });
				const { runId } = await seedScheduledRun(deps);
				await createWorkflowRunAttributeService({ repos }).setAttributes(namespaceRequestContext, {
					id: runId,
					attributes,
				});
				runIds.push(runId);
			}

			expect(await service.listWorkflowRuns(context, { filters: { attributes } })).toEqual({
				runs: [expect.objectContaining({ id: runIds[0] })],
			});
		}));

	test("finds runs by an inactive attribute, and none by a value that no run has", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const deps = { namespaceRequestContext: context, repos };
			await seedActiveAttribute(deps, { name: "customer", type: "string" });
			const { runId } = await seedScheduledRun(deps);
			await createWorkflowRunAttributeService({ repos }).setAttributes(context, {
				id: runId,
				attributes: [{ name: "customer", value: "abc" }],
			});
			await createAttributeService({ repos }).deactivateAttribute(context, "customer");

			expect(
				await service.listWorkflowRuns(context, { filters: { attributes: [{ name: "customer", value: "abc" }] } })
			).toEqual({ runs: [expect.objectContaining({ id: runId })] });
			expect(
				await service.listWorkflowRuns(context, { filters: { attributes: [{ name: "customer", value: "xyz" }] } })
			).toEqual({ runs: [] });
		}));

	test("does not filter by an empty list of attributes", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const { runId } = await seedScheduledRun({ namespaceRequestContext: context, repos });

			expect(await service.listWorkflowRuns(context, { filters: { attributes: [] } })).toEqual({
				runs: [expect.objectContaining({ id: runId })],
			});
		}));

	test("rejects the search with every problem it has, even when the workflow does not exist", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const deps = { namespaceRequestContext: context, repos };
			for (const name of ["customer", "label", "region"]) {
				await seedActiveAttribute(deps, { name, type: "string" });
			}
			await seedActiveAttribute(deps, { name: "reviewed", type: "boolean" });

			await expect(
				service.listWorkflowRuns(context, {
					filters: {
						workflow: { name: "checkout", source: "user", versionId: "v1" },
						attributes: [
							{ name: "channel", value: "web" },
							{ name: "reviewed", value: "yes" },
							{ name: "customer", value: "a".repeat(257) },
							{ name: "label", value: "a\0b" },
							{ name: "region", value: "eu" },
							{ name: "region", value: "us" },
						],
					},
				})
			).rejects.toMatchObject({
				code: "ATTRIBUTES_REJECTED",
				status: 400,
				message:
					"Attributes were rejected: channel does not exist; reviewed is boolean, but its value is string; customer is 257 characters long, the maximum is 256; label contains a NUL character; region is given more than once",
			});
		}));

	test("rejects a search for a name with a NUL character as one that does not exist", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);

			await expect(
				service.listWorkflowRuns(context, { filters: { attributes: [{ name: "cust\0mer", value: "abc" }] } })
			).rejects.toMatchObject({
				code: "ATTRIBUTES_REJECTED",
				status: 400,
				message: "Attributes were rejected: cust\0mer does not exist",
			});
		}));

	test("rejects a search with 14 attributes", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);

			await expect(
				service.listWorkflowRuns(context, {
					filters: { attributes: Array.from({ length: 14 }, (_, index) => ({ name: `label-${index}`, value: "abc" })) },
				})
			).rejects.toMatchObject({
				code: "ATTRIBUTES_REJECTED",
				message: "Attributes were rejected: 14 were given, the maximum is 13",
			});
		}));
});

describe("WorkflowRunService createWorkflowRun delay", () => {
	test("accepts a delay that starts the run in the last millisecond of the year 9999", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const input = { orderId: "order-1" };
			const now = 1_000_000;

			const runId = await withFakeClock(now, async () =>
				service.createWorkflowRun(context, {
					name: "checkout",
					versionId: "v1",
					input: asOpaquePayload(input),
					inputHash: { value: hashInput(input) },
					clientHasherApplied: false,
					clientCodecApplied: false,
					definitionInputCodecApplied: false,
					options: { delay: { milliseconds: MAX_TIMESTAMP_MS - now } },
				})
			);

			expect(await service.getWorkflowRunById(context, runId, undefined)).toEqual(
				expect.objectContaining({
					id: runId,
					state: expect.objectContaining({ status: "scheduled", scheduledAt: MAX_TIMESTAMP_MS }),
				})
			);
		}));

	test("refuses a delay that starts the run after the year 9999", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const input = { orderId: "order-1" };
			const now = 1_000_000;

			const creating = withFakeClock(now, async () =>
				service.createWorkflowRun(context, {
					name: "checkout",
					versionId: "v1",
					input: asOpaquePayload(input),
					inputHash: { value: hashInput(input) },
					clientHasherApplied: false,
					clientCodecApplied: false,
					definitionInputCodecApplied: false,
					options: { delay: { milliseconds: MAX_TIMESTAMP_MS - now + 1 } },
				})
			);

			await expect(creating).rejects.toThrow(ValidationError);
			await expect(creating).rejects.toThrow("The delay is too long");
		}));
});

describe("WorkflowRunService createWorkflowRun retry delay", () => {
	test("accepts a retry delay that puts the first retry in the last millisecond of the year 9999", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const input = { orderId: "order-1" };
			const now = 1_000_000;
			const retry = { type: "fixed" as const, maxAttempts: 2, delayMs: MAX_TIMESTAMP_MS - now };

			const runId = await withFakeClock(now, async () =>
				service.createWorkflowRun(context, {
					name: "checkout",
					versionId: "v1",
					input: asOpaquePayload(input),
					inputHash: { value: hashInput(input) },
					clientHasherApplied: false,
					clientCodecApplied: false,
					definitionInputCodecApplied: false,
					options: { retry },
				})
			);

			expect(await service.getWorkflowRunById(context, runId, undefined)).toEqual(
				expect.objectContaining({ id: runId, options: expect.objectContaining({ retry }) })
			);
		}));

	test("refuses a retry delay that puts the first retry after the year 9999", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const input = { orderId: "order-1" };
			const now = 1_000_000;

			const creating = withFakeClock(now, async () =>
				service.createWorkflowRun(context, {
					name: "checkout",
					versionId: "v1",
					input: asOpaquePayload(input),
					inputHash: { value: hashInput(input) },
					clientHasherApplied: false,
					clientCodecApplied: false,
					definitionInputCodecApplied: false,
					options: { retry: { type: "fixed", maxAttempts: 2, delayMs: MAX_TIMESTAMP_MS - now + 1 } },
				})
			);

			await expect(creating).rejects.toThrow(ValidationError);
			await expect(creating).rejects.toThrow("The retry delay is too long");
		}));

	test("refuses a retry delay that puts the first retry after the year 9999 once the run's delay is added", () =>
		withHarness(async ({ context, repos }) => {
			const { service } = createService(repos);
			const input = { orderId: "order-1" };
			const now = 1_000_000;

			// Neither delay passes the year 9999 on its own.
			const creating = withFakeClock(now, async () =>
				service.createWorkflowRun(context, {
					name: "checkout",
					versionId: "v1",
					input: asOpaquePayload(input),
					inputHash: { value: hashInput(input) },
					clientHasherApplied: false,
					clientCodecApplied: false,
					definitionInputCodecApplied: false,
					options: {
						delay: { milliseconds: 1 },
						retry: { type: "fixed", maxAttempts: 2, delayMs: MAX_TIMESTAMP_MS - now },
					},
				})
			);

			await expect(creating).rejects.toThrow(ValidationError);
			await expect(creating).rejects.toThrow("The retry delay is too long");
		}));
});

describe("WorkflowRunService imminent run timers", () => {
	test("creating a due run adds its timer to the priority queue", () =>
		withHarness(async ({ context, repos }) => {
			const timerPriorityQueue = createTimerPriorityQueue();
			const { service } = createService(
				repos,
				createTestImminentTimerQueue({ timerPriorityQueue, lookaheadWindowMs: 30_000 })
			);

			const input = { orderId: "order-1" };
			const inputHash = hashInput(input);
			const createdAtMs = Date.now();
			const runId = await withFakeClock(createdAtMs, () =>
				service.createWorkflowRun(context, {
					name: "checkout",
					versionId: "v1",
					input: asOpaquePayload(input),
					inputHash: { value: inputHash },
					clientHasherApplied: false,
					clientCodecApplied: false,
					definitionInputCodecApplied: false,
				})
			);

			expect(await timerPriorityQueue.popDue({ maxRank: Number.MAX_SAFE_INTEGER, limit: 10 })).toEqual([
				{ type: "scheduled", id: runId, rank: computeRank({ dueAt: createdAtMs }) },
			]);
		}));

	test("the created run's timer carries its priority", () =>
		withHarness(async ({ context, repos }) => {
			const timerPriorityQueue = createTimerPriorityQueue();
			const { service } = createService(
				repos,
				createTestImminentTimerQueue({ timerPriorityQueue, lookaheadWindowMs: 30_000 })
			);

			const input = { orderId: "order-1" };
			const inputHash = hashInput(input);
			const createdAtMs = Date.now();
			const runId = await withFakeClock(createdAtMs, () =>
				service.createWorkflowRun(context, {
					name: "checkout",
					versionId: "v1",
					input: asOpaquePayload(input),
					inputHash: { value: inputHash },
					clientHasherApplied: false,
					clientCodecApplied: false,
					definitionInputCodecApplied: false,
					options: { priority: 2 },
				})
			);

			expect(await timerPriorityQueue.popDue({ maxRank: Number.MAX_SAFE_INTEGER, limit: 10 })).toEqual([
				{ type: "scheduled", id: runId, rank: computeRank({ dueAt: createdAtMs, priority: 2 }) },
			]);
		}));

	test("a run due beyond the lookahead window adds no timer", () =>
		withHarness(async ({ context, repos }) => {
			const timerPriorityQueue = createTimerPriorityQueue();
			const { service } = createService(
				repos,
				createTestImminentTimerQueue({ timerPriorityQueue, lookaheadWindowMs: 30_000 })
			);

			const input = { orderId: "order-1" };
			await service.createWorkflowRun(context, {
				name: "checkout",
				versionId: "v1",
				input: asOpaquePayload(input),
				inputHash: { value: hashInput(input) },
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
				options: { delay: { minutes: 1 } },
			});

			expect(await timerPriorityQueue.peekNext()).toBeNull();
		}));

	test("returning an existing run from a reference adds no timer", () =>
		withHarness(async ({ context, repos }) => {
			const timerPriorityQueue = createTimerPriorityQueue();
			const { service } = createService(
				repos,
				createTestImminentTimerQueue({ timerPriorityQueue, lookaheadWindowMs: 30_000 })
			);

			const input = { orderId: "order-1" };
			const inputHash = hashInput(input);
			const request = {
				name: "checkout",
				versionId: "v1",
				input: asOpaquePayload(input),
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
				inputHash: { value: inputHash },
				options: { reference: { id: "order-ref-1" } },
			};
			const createdAtMs = Date.now();
			const runId = await withFakeClock(createdAtMs, () => service.createWorkflowRun(context, request));

			expect(await timerPriorityQueue.popDue({ maxRank: Number.MAX_SAFE_INTEGER, limit: 10 })).toEqual([
				{ type: "scheduled", id: runId, rank: computeRank({ dueAt: createdAtMs }) },
			]);

			const existingRunId = await service.createWorkflowRun(context, request);
			expect(existingRunId).toBe(runId);

			expect(await timerPriorityQueue.peekNext()).toBeNull();
		}));

	test("cancelling a parent with a live child adds the cancellation run's timer to the priority queue", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parent = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const timerPriorityQueue = createTimerPriorityQueue();
			const { service } = createService(
				repos,
				createTestImminentTimerQueue({ timerPriorityQueue, lookaheadWindowMs: 30_000 })
			);

			const childInput = { orderId: "order-9" };
			const childInputHash = hashInput(childInput);
			const childCreatedAtMs = Date.now();
			const childRunId = await withFakeClock(childCreatedAtMs, () =>
				service.createWorkflowRun(context, {
					name: parent.workflowName,
					versionId: parent.workflowVersionId,
					input: asOpaquePayload(childInput),
					inputHash: { value: childInputHash },
					clientHasherApplied: false,
					clientCodecApplied: false,
					definitionInputCodecApplied: false,
					parent: { workflowRunId: parent.runId, expectedRevision: parent.revisionWhenClaimed, sequence: 1 },
				})
			);
			expect(await timerPriorityQueue.popDue({ maxRank: Number.MAX_SAFE_INTEGER, limit: 10 })).toEqual([
				{ type: "scheduled", id: childRunId, rank: computeRank({ dueAt: childCreatedAtMs }) },
			]);

			const cancelledAtMs = childCreatedAtMs + 5;
			await withFakeClock(cancelledAtMs, () => service.cancelByIds(context, { ids: [parent.runId] }));

			const scheduledRuns = await repos.workflowRun.listByFilters(
				{ namespaceId: context.namespaceId, status: "scheduled" },
				{ limit: 10 },
				{ order: "asc" }
			);
			const cancellationRun = scheduledRuns.find((row) => row.id !== childRunId);
			if (!cancellationRun) {
				throw new Error("cancel-child-runs run was not scheduled");
			}

			expect(await timerPriorityQueue.popDue({ maxRank: Number.MAX_SAFE_INTEGER, limit: 10 })).toEqual([
				{ type: "scheduled", id: cancellationRun.id, rank: computeRank({ dueAt: cancelledAtMs }) },
			]);
		}));

	test("the cancellation run inherits the cancelled parent's priority", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parent = await seedClaimedRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ options: { priority: 2 } }
			);
			const timerPriorityQueue = createTimerPriorityQueue();
			const { service } = createService(
				repos,
				createTestImminentTimerQueue({ timerPriorityQueue, lookaheadWindowMs: 30_000 })
			);

			// The child carries no priority of its own: the cascade's priority can only come
			// from the cancelled parent.
			const childInput = { orderId: "order-9" };
			const childRunId = await service.createWorkflowRun(context, {
				name: parent.workflowName,
				versionId: parent.workflowVersionId,
				input: asOpaquePayload(childInput),
				inputHash: { value: hashInput(childInput) },
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
				parent: { workflowRunId: parent.runId, expectedRevision: parent.revisionWhenClaimed, sequence: 1 },
			});
			await timerPriorityQueue.popDue({ maxRank: Number.MAX_SAFE_INTEGER, limit: 10 });

			const cancelledAtMs = Date.now();
			await withFakeClock(cancelledAtMs, () => service.cancelByIds(context, { ids: [parent.runId] }));

			const scheduledRuns = await repos.workflowRun.listByFilters(
				{ namespaceId: context.namespaceId, status: "scheduled" },
				{ limit: 10 },
				{ order: "asc" }
			);
			const cancellationRun = scheduledRuns.find((row) => row.id !== childRunId);
			if (!cancellationRun) {
				throw new Error("cancel-child-runs run was not scheduled");
			}

			expect(await timerPriorityQueue.popDue({ maxRank: Number.MAX_SAFE_INTEGER, limit: 10 })).toEqual([
				{ type: "scheduled", id: cancellationRun.id, rank: computeRank({ dueAt: cancelledAtMs, priority: 2 }) },
			]);

			const cancellationRunRecord = await repos.workflowRun.getByIdWithState({
				namespaceId: context.namespaceId,
				id: cancellationRun.id,
			});
			expect(cancellationRunRecord).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({
						id: cancellationRun.id,
						options: expect.objectContaining({ priority: 2 }),
					}),
				})
			);
		}));
});
