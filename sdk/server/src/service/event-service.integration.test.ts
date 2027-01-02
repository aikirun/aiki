import { asConfigProvider } from "@aikirun/lib/config";
import { NotFoundError } from "@aikirun/lib/error";
import { noopLogger } from "@aikirun/lib/logger";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import { inMemoryTimerPriorityQueue } from "@aikirun/memory";
import { asOpaquePayload } from "@aikirun/testing/payload";
import type { WorkflowRunId } from "@aikirun/types/workflow/run";
import { describe, expect, test } from "vitest";

import { createWorkflowRunStateMachine } from "./state-machine/workflow-run-state-machine";
import type { Repositories } from "../infra/db/types";
import { createImminentTimerQueue, type ImminentTimerQueue } from "../infra/timer/imminent-timer-queue";
import { computeRank } from "../lib/rank";
import { createEventService } from "../service/event-service";
import { withFakeClock } from "../testing/clock";
import { handlerConfigProvider } from "../testing/config";
import { createServiceHarness } from "../testing/harness";
import { seedAwaitingEventRun, seedClaimedRun, seedSleepingRun } from "../testing/seed/run";

const withHarness = createServiceHarness();

function createService(repos: Repositories, imminentTimerQueue?: ImminentTimerQueue) {
	const workflowRunStateMachine = createWorkflowRunStateMachine({
		repos,
		configProvider: handlerConfigProvider,
		imminentTimerQueue,
	});
	return createEventService({ repos, workflowRunStateMachine });
}

describe("EventService sendEventToWorkflowRun", () => {
	test("records a received wait carrying the event data", () =>
		withHarness(async ({ repos, context, publisher }) => {
			const { runId } = await seedClaimedRun({ repos, namespaceRequestContext: context, publisher });

			await createService(repos).sendEventToWorkflowRun(context, {
				runId: runId as WorkflowRunId,
				eventName: "orderShipped",
				data: asOpaquePayload({ trackingId: "TRK-1" }),
				clientCodecApplied: false,
				reference: undefined,
			});

			expect(await repos.eventOrWaitTimeout.listByWorkflowRunId(runId)).toEqual([
				expect.objectContaining({
					workflowRunId: runId,
					name: "orderShipped",
					type: "event",
					data: { trackingId: "TRK-1" },
					clientCodecApplied: false,
					referenceId: null,
					signalSequence: 1,
				}),
			]);
		}));

	test("records the sender's declaration on the wait, regardless of the run's own declaration", () =>
		withHarness(async ({ repos, context, publisher }) => {
			// The seeded run declares no client codec; the sender declares one.
			const { runId } = await seedClaimedRun({ repos, namespaceRequestContext: context, publisher });
			const encodedData = asOpaquePayload({ encoded: "TRK-1" });

			await createService(repos).sendEventToWorkflowRun(context, {
				runId: runId as WorkflowRunId,
				eventName: "orderShipped",
				data: encodedData,
				clientCodecApplied: true,
				reference: undefined,
			});

			expect(await repos.eventOrWaitTimeout.listByWorkflowRunId(runId)).toEqual([
				expect.objectContaining({
					workflowRunId: runId,
					name: "orderShipped",
					type: "event",
					data: encodedData,
					clientCodecApplied: true,
				}),
			]);
		}));

	test("a repeat send under the same reference records one wait", () =>
		withHarness(async ({ repos, context, publisher }) => {
			const { runId } = await seedClaimedRun({ repos, namespaceRequestContext: context, publisher });
			const eventService = createService(repos);

			const send = (trackingId: string) =>
				eventService.sendEventToWorkflowRun(context, {
					runId: runId as WorkflowRunId,
					eventName: "orderShipped",
					data: asOpaquePayload({ trackingId }),
					clientCodecApplied: false,
					reference: { id: "carrier-callback-1" },
				});

			await send("TRK-1");
			await send("TRK-2");

			expect(await repos.eventOrWaitTimeout.listByWorkflowRunId(runId)).toEqual([
				expect.objectContaining({
					workflowRunId: runId,
					name: "orderShipped",
					type: "event",
					data: { trackingId: "TRK-1" },
					referenceId: "carrier-callback-1",
					// The deduplicated repeat send bumped the sequence but wrote no row; the
					// first send's stamp survives.
					signalSequence: 1,
				}),
			]);
			// The bump is unconditional — it happens before the send can know it is a
			// duplicate. The run's counter shows both sends; only the row shows one.
			const run = await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: runId });
			expect(run).toEqual(expect.objectContaining({ run: expect.objectContaining({ id: runId, signalSequence: 2 }) }));
		}));

	test("two sends without a reference record two waits", () =>
		withHarness(async ({ repos, context, publisher }) => {
			const { runId } = await seedClaimedRun({ repos, namespaceRequestContext: context, publisher });
			const eventService = createService(repos);

			const send = (trackingId: string) =>
				eventService.sendEventToWorkflowRun(context, {
					runId: runId as WorkflowRunId,
					eventName: "orderShipped",
					data: asOpaquePayload({ trackingId }),
					clientCodecApplied: false,
					reference: undefined,
				});

			await send("TRK-1");
			await send("TRK-2");

			expect(await repos.eventOrWaitTimeout.listByWorkflowRunId(runId)).toEqual([
				expect.objectContaining({
					name: "orderShipped",
					type: "event",
					data: { trackingId: "TRK-1" },
					signalSequence: 1,
				}),
				expect.objectContaining({
					name: "orderShipped",
					type: "event",
					data: { trackingId: "TRK-2" },
					signalSequence: 2,
				}),
			]);
		}));

	test("rejects a send to a run that does not exist", () =>
		withHarness(async ({ repos, context }) => {
			await expect(
				createService(repos).sendEventToWorkflowRun(context, {
					runId: "01JZZZZZZZZZZZZZZZZZZZZZZZ" as WorkflowRunId,
					eventName: "orderShipped",
					data: asOpaquePayload({ trackingId: "TRK-1" }),
					clientCodecApplied: false,
					reference: undefined,
				})
			).rejects.toThrow(NotFoundError);
		}));
});

describe("EventService sendEventToWorkflowRun waking a suspended run", () => {
	test("schedules a run waiting for an event of that name", () =>
		withHarness(async ({ repos, context, publisher }) => {
			const { runId } = await seedAwaitingEventRun(
				{ repos, namespaceRequestContext: context, publisher },
				{ eventName: "orderShipped" }
			);
			const sentAt = Date.now() as TimestampMs;

			await withFakeClock(sentAt, () =>
				createService(repos).sendEventToWorkflowRun(context, {
					runId: runId as WorkflowRunId,
					eventName: "orderShipped",
					data: asOpaquePayload({ trackingId: "TRK-1" }),
					clientCodecApplied: false,
					reference: undefined,
				})
			);

			expect(await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: runId })).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({ id: runId, status: "scheduled" }),
					state: { status: "scheduled", reason: "event", scheduledAt: sentAt },
				})
			);
		}));

	test("adds the woken run's timer to the priority queue", () =>
		withHarness(async ({ repos, context, publisher }) => {
			const { runId } = await seedAwaitingEventRun(
				{ repos, namespaceRequestContext: context, publisher },
				{ eventName: "orderShipped" }
			);

			const timerPriorityQueue = inMemoryTimerPriorityQueue()({ name: "runs", logger: noopLogger });
			const eventService = createService(
				repos,
				createImminentTimerQueue({
					timerPriorityQueue,
					configProvider: asConfigProvider(() => ({ lookaheadWindowMs: 30_000, overshootMs: 0 })),
					logger: noopLogger,
				})
			);

			const sentAt = Date.now() as TimestampMs;
			await withFakeClock(sentAt, () =>
				eventService.sendEventToWorkflowRun(context, {
					runId: runId as WorkflowRunId,
					eventName: "orderShipped",
					data: asOpaquePayload({ trackingId: "TRK-1" }),
					clientCodecApplied: false,
					reference: undefined,
				})
			);

			expect(await timerPriorityQueue.popDue({ maxRank: Number.MAX_SAFE_INTEGER, limit: 10 })).toEqual([
				{ type: "scheduled", id: runId, rank: computeRank({ dueAt: sentAt }) },
			]);
		}));

	test("leaves a run waiting for a different event name as it was", () =>
		withHarness(async ({ repos, context, publisher }) => {
			const { runId, revisionWhenSuspended } = await seedAwaitingEventRun(
				{ repos, namespaceRequestContext: context, publisher },
				{ eventName: "orderShipped" }
			);

			await createService(repos).sendEventToWorkflowRun(context, {
				runId: runId as WorkflowRunId,
				eventName: "orderCancelled",
				data: asOpaquePayload({ reason: "customer changed their mind" }),
				clientCodecApplied: false,
				reference: undefined,
			});

			expect(await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: runId })).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({ id: runId, status: "awaiting_event", revision: revisionWhenSuspended }),
					state: { status: "awaiting_event", eventName: "orderShipped" },
				})
			);
			expect(await repos.eventOrWaitTimeout.listByWorkflowRunId(runId)).toEqual([
				expect.objectContaining({ name: "orderCancelled", type: "event" }),
			]);
		}));

	test("a repeat send under the same reference does not wake a run parked on that event again", () =>
		withHarness(async ({ repos, context, publisher }) => {
			const { runId, revisionWhenClaimed } = await seedClaimedRun({
				repos,
				namespaceRequestContext: context,
				publisher,
			});
			const eventService = createService(repos);
			const send = () =>
				eventService.sendEventToWorkflowRun(context, {
					runId: runId as WorkflowRunId,
					eventName: "payment",
					data: asOpaquePayload({ transactionId: "txn_abc" }),
					clientCodecApplied: false,
					reference: { id: "payment-123" },
				});

			// The first send is recorded while the run is running, so it wakes nothing.
			await send();
			// The run parks on the same event name again, with that event already recorded.
			const workflowRunStateMachine = createWorkflowRunStateMachine({
				repos,
				configProvider: handlerConfigProvider,
			});
			const parked = await workflowRunStateMachine.transitionState(context, {
				type: "optimistic",
				id: runId,
				state: { status: "awaiting_event", eventName: "payment" },
				expectedRevision: revisionWhenClaimed,
				expectedSignalSequence: 1,
			});

			// The repeat send adds no event, so it must not schedule the run.
			await send();

			expect(await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: runId })).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({ id: runId, status: "awaiting_event", revision: parked.revision }),
					state: { status: "awaiting_event", eventName: "payment" },
				})
			);
			expect(await repos.eventOrWaitTimeout.listByWorkflowRunId(runId)).toEqual([
				expect.objectContaining({ name: "payment", type: "event", referenceId: "payment-123" }),
			]);
		}));

	test("leaves a running run running", () =>
		withHarness(async ({ repos, context, publisher }) => {
			const { runId, revisionWhenClaimed } = await seedClaimedRun({
				repos,
				namespaceRequestContext: context,
				publisher,
			});

			await createService(repos).sendEventToWorkflowRun(context, {
				runId: runId as WorkflowRunId,
				eventName: "orderShipped",
				data: asOpaquePayload({ trackingId: "TRK-1" }),
				clientCodecApplied: false,
				reference: undefined,
			});

			expect(await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: runId })).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({ id: runId, status: "running", revision: revisionWhenClaimed }),
					state: { status: "running" },
				})
			);
		}));
});

describe("EventService multicastEventToWorkflowRuns", () => {
	test("delivers the event to every run it is given", () =>
		withHarness(async ({ repos, context, publisher }) => {
			const first = await seedClaimedRun({ repos, namespaceRequestContext: context, publisher });
			const second = await seedClaimedRun({ repos, namespaceRequestContext: context, publisher });

			const result = await createService(repos).multicastEventToWorkflowRuns(context, {
				runIds: [first.runId, second.runId] as WorkflowRunId[],
				eventName: "orderShipped",
				data: asOpaquePayload({ trackingId: "TRK-1" }),
				clientCodecApplied: false,
				reference: undefined,
			});

			expect({ sentIds: Array.from(result.sentIds).sort(), failedIds: result.failedIds }).toEqual({
				sentIds: [first.runId, second.runId].sort(),
				failedIds: [],
			});
			expect(await repos.eventOrWaitTimeout.listByWorkflowRunId(first.runId)).toEqual([
				expect.objectContaining({ name: "orderShipped", type: "event", data: { trackingId: "TRK-1" } }),
			]);
			expect(await repos.eventOrWaitTimeout.listByWorkflowRunId(second.runId)).toEqual([
				expect.objectContaining({ name: "orderShipped", type: "event", data: { trackingId: "TRK-1" } }),
			]);
		}));

	test("delivers once to a run listed twice", () =>
		withHarness(async ({ repos, context, publisher }) => {
			const { runId } = await seedClaimedRun({ repos, namespaceRequestContext: context, publisher });

			const result = await createService(repos).multicastEventToWorkflowRuns(context, {
				runIds: [runId, runId] as WorkflowRunId[],
				eventName: "orderShipped",
				data: asOpaquePayload({ trackingId: "TRK-1" }),
				clientCodecApplied: false,
				reference: undefined,
			});

			expect(result).toEqual({ sentIds: [runId], failedIds: [] });
			expect(await repos.eventOrWaitTimeout.listByWorkflowRunId(runId)).toEqual([
				expect.objectContaining({ name: "orderShipped", type: "event", data: { trackingId: "TRK-1" } }),
			]);
		}));

	test("delivers to the runs it reached and reports the one it could not", () =>
		withHarness(async ({ repos, context, publisher }) => {
			const reachable = await seedClaimedRun({ repos, namespaceRequestContext: context, publisher });
			const missingRunId = "01JZZZZZZZZZZZZZZZZZZZZZZZ";

			const result = await createService(repos).multicastEventToWorkflowRuns(context, {
				runIds: [reachable.runId, missingRunId] as WorkflowRunId[],
				eventName: "orderShipped",
				data: asOpaquePayload({ trackingId: "TRK-1" }),
				clientCodecApplied: false,
				reference: undefined,
			});

			expect(result).toEqual({ sentIds: [reachable.runId], failedIds: [missingRunId] });
			expect(await repos.eventOrWaitTimeout.listByWorkflowRunId(reachable.runId)).toEqual([
				expect.objectContaining({ name: "orderShipped", type: "event", data: { trackingId: "TRK-1" } }),
			]);
		}));

	test("wakes the run waiting for the event and leaves a sleeping one asleep", () =>
		withHarness(async ({ repos, context, publisher }) => {
			const awaitingEventRun = await seedAwaitingEventRun(
				{ repos, namespaceRequestContext: context, publisher },
				{ eventName: "orderShipped" }
			);
			const sleeping = await seedSleepingRun(
				{ repos, namespaceRequestContext: context, publisher },
				{ durationMs: 60_000 }
			);

			const result = await createService(repos).multicastEventToWorkflowRuns(context, {
				runIds: [awaitingEventRun.runId, sleeping.runId] as WorkflowRunId[],
				eventName: "orderShipped",
				data: asOpaquePayload({ trackingId: "TRK-1" }),
				clientCodecApplied: false,
				reference: undefined,
			});

			expect({ sentIds: Array.from(result.sentIds).sort(), failedIds: result.failedIds }).toEqual({
				sentIds: [awaitingEventRun.runId, sleeping.runId].sort(),
				failedIds: [],
			});

			expect(
				await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: awaitingEventRun.runId })
			).toEqual(
				expect.objectContaining({ run: expect.objectContaining({ id: awaitingEventRun.runId, status: "scheduled" }) })
			);
			expect(
				await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: sleeping.runId })
			).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({
						id: sleeping.runId,
						status: "sleeping",
						revision: sleeping.revisionWhenAsleep,
					}),
					state: { status: "sleeping", durationMs: 60_000, wakeupAt: sleeping.wakeupAt },
				})
			);
			expect(await repos.sleep.listByWorkflowRunId(sleeping.runId)).toEqual([
				expect.objectContaining({
					status: "sleeping",
					wakeupAt: sleeping.wakeupAt,
					completedAt: null,
					cancelledAt: null,
				}),
			]);
		}));
});
