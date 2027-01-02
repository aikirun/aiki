import { noopLogger } from "@aikirun/lib/logger";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import { inMemoryTimerPriorityQueue } from "@aikirun/memory";
import { describe, expect, test } from "vitest";

import { processImminentEventWaitTimedOutRuns, queueEventWaitTimedOutRuns } from "./imminent-event-wait-timed-out-runs";
import { defaultServerRuntimeConfig } from "../config/runtime";
import { computeRank } from "../lib/rank";
import { withFakeClock } from "../testing/clock";
import { namespaceRequestContextFactory } from "../testing/data-factory/middleware/context";
import { createDaemonHarness } from "../testing/harness";
import { seedAwaitingEventRun } from "../testing/seed/run";

const withHarness = createDaemonHarness();

const namespaceRequestContext = namespaceRequestContextFactory.build();

const EPOCH_MS = 1 as TimestampMs;
const ONE_HOUR_MS = 1 * 60 * 60 * 1000;

const { republishBackoff } = defaultServerRuntimeConfig.daemons.publishPendingOutboxEntries;

describe("processImminentEventWaitTimedOutRuns", () => {
	test("queues a run whose event wait timed out", () =>
		withHarness(async (deps) => {
			const { context, repos, publisher } = deps;
			// Suspended at the epoch with a 1ms timeout: the deadline is overdue for any daemon
			// pass under the real clock.
			const { runId, revisionWhenSuspended } = await withFakeClock(EPOCH_MS, () =>
				seedAwaitingEventRun(
					{ daemonContext: context, namespaceRequestContext, repos, publisher },
					{ eventName: "orderShipped", timeoutInMs: 1 }
				)
			);

			await processImminentEventWaitTimedOutRuns(
				context,
				{ repos },
				{
					pageSize: 100,
					lookaheadWindowMs: 0,
					overshootMs: 0,
					republishBackoff,
					chunk: { size: 100, maxConcurrency: 10 },
				}
			);

			const run = await repos.workflowRun.getByIdWithState({
				namespaceId: namespaceRequestContext.namespaceId,
				id: runId,
			});
			expect(run).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({ id: runId, status: "queued", revision: revisionWhenSuspended + 1 }),
					state: { status: "queued", reason: "event_wait_timeout" },
				})
			);
		}));

	test("stamps the timeout row with the run's bumped sequence", () =>
		withHarness(async (deps) => {
			const { context, repos, publisher } = deps;
			const { runId } = await withFakeClock(EPOCH_MS, () =>
				seedAwaitingEventRun(
					{ daemonContext: context, namespaceRequestContext, repos, publisher },
					{ eventName: "orderShipped", timeoutInMs: 1 }
				)
			);

			const timedOutAt = Date.now() as TimestampMs;
			await withFakeClock(timedOutAt, () =>
				processImminentEventWaitTimedOutRuns(
					context,
					{ repos },
					{
						pageSize: 100,
						lookaheadWindowMs: 0,
						overshootMs: 0,
						republishBackoff,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				)
			);

			expect(await repos.eventOrWaitTimeout.listByWorkflowRunId(runId)).toEqual([
				expect.objectContaining({
					workflowRunId: runId,
					name: "orderShipped",
					type: "timeout",
					timedOutAt,
					data: null,
					clientCodecApplied: false,
					referenceId: null,
					signalSequence: 1,
				}),
			]);
			const run = await repos.workflowRun.getByIdWithState({
				namespaceId: namespaceRequestContext.namespaceId,
				id: runId,
			});
			expect(run).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({ id: runId, status: "queued", signalSequence: 1 }),
					state: { status: "queued", reason: "event_wait_timeout" },
				})
			);
		}));

	test("mints a fresh pending outbox row ranked at the wait's deadline", () =>
		withHarness(async (deps) => {
			const { context, repos, publisher } = deps;
			const { runId, workflowSource, workflowName, workflowVersionId } = await withFakeClock(EPOCH_MS, () =>
				seedAwaitingEventRun(
					{ daemonContext: context, namespaceRequestContext, repos, publisher },
					{ eventName: "orderShipped", timeoutInMs: 1 }
				)
			);

			expect(
				await repos.workflowRunOutbox.getByWorkflowRunId({
					namespaceId: namespaceRequestContext.namespaceId,
					workflowRunId: runId,
				})
			).toBeNull();

			await processImminentEventWaitTimedOutRuns(
				context,
				{ repos },
				{
					pageSize: 100,
					lookaheadWindowMs: 0,
					overshootMs: 0,
					republishBackoff,
					chunk: { size: 100, maxConcurrency: 10 },
				}
			);

			expect(
				await repos.workflowRunOutbox.getByWorkflowRunId({
					namespaceId: namespaceRequestContext.namespaceId,
					workflowRunId: runId,
				})
			).toEqual(
				expect.objectContaining({
					workflowRunId: runId,
					status: "pending",
					workflowSource,
					workflowName,
					workflowVersionId,
					// computeRank(timeoutAt = EPOCH_MS + 1, default priority 5) = 2 * 10 + 5.
					rank: 25,
					nextPublishAttemptRank: 25,
				})
			);
		}));

	test("charges no execution attempt for the timed-out wait", () =>
		withHarness(async (deps) => {
			const { context, repos, publisher } = deps;
			const { runId, attemptsWhenClaimed } = await withFakeClock(EPOCH_MS, () =>
				seedAwaitingEventRun(
					{ daemonContext: context, namespaceRequestContext, repos, publisher },
					{ eventName: "orderShipped", timeoutInMs: 1 }
				)
			);

			await processImminentEventWaitTimedOutRuns(
				context,
				{ repos },
				{
					pageSize: 100,
					lookaheadWindowMs: 0,
					overshootMs: 0,
					republishBackoff,
					chunk: { size: 100, maxConcurrency: 10 },
				}
			);

			const run = await repos.workflowRun.getByIdWithState({
				namespaceId: namespaceRequestContext.namespaceId,
				id: runId,
			});
			expect(run).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({ id: runId, status: "queued", attempts: attemptsWhenClaimed }),
				})
			);
		}));

	test("publishes the fresh outbox row when a publisher is wired", () =>
		withHarness(async (deps) => {
			const { context, repos, publisher } = deps;
			const { runId } = await withFakeClock(EPOCH_MS, () =>
				seedAwaitingEventRun(
					{ daemonContext: context, namespaceRequestContext, repos, publisher },
					{ eventName: "orderShipped", timeoutInMs: 1 }
				)
			);

			await processImminentEventWaitTimedOutRuns(
				context,
				{ repos, publisher },
				{
					pageSize: 100,
					lookaheadWindowMs: 0,
					overshootMs: 0,
					republishBackoff,
					chunk: { size: 100, maxConcurrency: 10 },
				}
			);

			expect(
				await repos.workflowRunOutbox.getByWorkflowRunId({
					namespaceId: namespaceRequestContext.namespaceId,
					workflowRunId: runId,
				})
			).toEqual(expect.objectContaining({ workflowRunId: runId, status: "published" }));
		}));

	test("leaves a run whose deadline has not passed suspended", () =>
		withHarness(async (deps) => {
			const { context, repos, publisher } = deps;
			const { runId, revisionWhenSuspended } = await seedAwaitingEventRun(
				{ daemonContext: context, namespaceRequestContext, repos, publisher },
				{ eventName: "orderShipped", timeoutInMs: ONE_HOUR_MS }
			);

			await processImminentEventWaitTimedOutRuns(
				context,
				{ repos },
				{
					pageSize: 100,
					lookaheadWindowMs: 0,
					overshootMs: 0,
					republishBackoff,
					chunk: { size: 100, maxConcurrency: 10 },
				}
			);

			const run = await repos.workflowRun.getByIdWithState({
				namespaceId: namespaceRequestContext.namespaceId,
				id: runId,
			});
			expect(run).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({ id: runId, status: "awaiting_event", revision: revisionWhenSuspended }),
				})
			);
			expect(await repos.eventOrWaitTimeout.listByWorkflowRunId(runId)).toEqual([]);
			expect(
				await repos.workflowRunOutbox.getByWorkflowRunId({
					namespaceId: namespaceRequestContext.namespaceId,
					workflowRunId: runId,
				})
			).toBeNull();
		}));

	test("never times out a wait without a deadline", () =>
		withHarness(async (deps) => {
			const { context, repos, publisher } = deps;
			// Suspended at the epoch: any deadline this old would be overdue — only the absent
			// timeout spares the run.
			const { runId, revisionWhenSuspended } = await withFakeClock(EPOCH_MS, () =>
				seedAwaitingEventRun(
					{ daemonContext: context, namespaceRequestContext, repos, publisher },
					{ eventName: "orderShipped" }
				)
			);

			await processImminentEventWaitTimedOutRuns(
				context,
				{ repos },
				{
					pageSize: 100,
					lookaheadWindowMs: 0,
					overshootMs: 0,
					republishBackoff,
					chunk: { size: 100, maxConcurrency: 10 },
				}
			);

			const run = await repos.workflowRun.getByIdWithState({
				namespaceId: namespaceRequestContext.namespaceId,
				id: runId,
			});
			expect(run).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({ id: runId, status: "awaiting_event", revision: revisionWhenSuspended }),
				})
			);
			expect(await repos.eventOrWaitTimeout.listByWorkflowRunId(runId)).toEqual([]);
			expect(
				await repos.workflowRunOutbox.getByWorkflowRunId({
					namespaceId: namespaceRequestContext.namespaceId,
					workflowRunId: runId,
				})
			).toBeNull();
		}));

	test("queues the due wait and hands the imminent one to the timer priority queue", () =>
		withHarness(async (deps) => {
			const { context, repos, publisher } = deps;
			const due = await withFakeClock(EPOCH_MS, () =>
				seedAwaitingEventRun(
					{ daemonContext: context, namespaceRequestContext, repos, publisher },
					{ eventName: "orderShipped", timeoutInMs: 1 }
				)
			);

			const suspendedAt = Date.now() as TimestampMs;
			const imminent = await withFakeClock(suspendedAt, () =>
				seedAwaitingEventRun(
					{ daemonContext: context, namespaceRequestContext, repos, publisher },
					{ eventName: "orderShipped", timeoutInMs: ONE_HOUR_MS }
				)
			);

			const timerPriorityQueue = inMemoryTimerPriorityQueue()({ name: "runs", logger: noopLogger });
			// Frozen at the instant the run was suspended: the due wait's deadline is behind now, the imminent
			// one an hour ahead but inside the two-hour lookahead window.
			await withFakeClock(suspendedAt, () =>
				processImminentEventWaitTimedOutRuns(
					context,
					{ repos, timerPriorityQueue },
					{
						pageSize: 100,
						lookaheadWindowMs: 2 * ONE_HOUR_MS,
						overshootMs: 0,
						republishBackoff,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				)
			);

			expect(await timerPriorityQueue.popDue({ maxRank: Number.MAX_SAFE_INTEGER, limit: 10 })).toEqual([
				{
					type: "event_wait_timeout",
					id: imminent.runId,
					rank: computeRank({ dueAt: suspendedAt + ONE_HOUR_MS }),
				},
			]);

			const dueRun = await repos.workflowRun.getByIdWithState({
				namespaceId: namespaceRequestContext.namespaceId,
				id: due.runId,
			});
			expect(dueRun).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({ id: due.runId, status: "queued" }),
					state: { status: "queued", reason: "event_wait_timeout" },
				})
			);

			const imminentRun = await repos.workflowRun.getByIdWithState({
				namespaceId: namespaceRequestContext.namespaceId,
				id: imminent.runId,
			});
			expect(imminentRun).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({
						id: imminent.runId,
						status: "awaiting_event",
						revision: imminent.revisionWhenSuspended,
					}),
				})
			);
		}));

	test("drains every due wait when they outnumber the limit", () =>
		withHarness(async (deps) => {
			const { context, repos, publisher } = deps;
			const seedDeps = { daemonContext: context, namespaceRequestContext, repos, publisher };
			const suspendedRuns = await withFakeClock(EPOCH_MS, async () => [
				await seedAwaitingEventRun(seedDeps, { eventName: "orderShipped", timeoutInMs: 1 }),
				await seedAwaitingEventRun(seedDeps, { eventName: "orderShipped", timeoutInMs: 1 }),
				await seedAwaitingEventRun(seedDeps, { eventName: "orderShipped", timeoutInMs: 1 }),
			]);

			await processImminentEventWaitTimedOutRuns(
				context,
				{ repos },
				{
					pageSize: 2,
					lookaheadWindowMs: 0,
					overshootMs: 0,
					republishBackoff,
					chunk: { size: 100, maxConcurrency: 10 },
				}
			);

			for (const { runId } of suspendedRuns) {
				const run = await repos.workflowRun.getByIdWithState({
					namespaceId: namespaceRequestContext.namespaceId,
					id: runId,
				});
				expect(run).toEqual(expect.objectContaining({ run: expect.objectContaining({ id: runId, status: "queued" }) }));
			}
		}));
});

describe("queueEventWaitTimedOutRuns", () => {
	test("skips a run that moved after the listing without bumping or stamping it twice", () =>
		withHarness(async (deps) => {
			const { context, repos, publisher } = deps;
			const runA = await withFakeClock(EPOCH_MS, () =>
				seedAwaitingEventRun(
					{ daemonContext: context, namespaceRequestContext, repos, publisher },
					{ eventName: "orderShipped", timeoutInMs: 1 }
				)
			);
			const runB = await withFakeClock(EPOCH_MS, () =>
				seedAwaitingEventRun(
					{ daemonContext: context, namespaceRequestContext, repos, publisher },
					{ eventName: "orderShipped", timeoutInMs: 1 }
				)
			);

			const listedRuns = await repos.workflowRun.listEventWaitTimedOutRuns(context, Date.now() as TimestampMs, 100);
			expect(listedRuns.map((run) => run.id).sort()).toEqual([runA.runId, runB.runId].sort());

			const rankedRuns = listedRuns.map((run) => ({ ...run, rank: computeRank({ dueAt: run.dueAt }) }));
			const listedA = rankedRuns.find((run) => run.id === runA.runId);
			const listedB = rankedRuns.find((run) => run.id === runB.runId);
			if (!listedA || !listedB) {
				throw new Error("Both suspended runs must be listed as due");
			}

			// The first pass queues A, moving it past the listing's revision snapshot.
			await queueEventWaitTimedOutRuns(context, repos, undefined, republishBackoff, [listedA]);

			// The replayed batch still carries A at the revision it had when suspended — the race the
			// revision guard settles. A must not get a second row, stamp, or bump.
			await queueEventWaitTimedOutRuns(context, repos, undefined, republishBackoff, [listedA, listedB]);

			expect(await repos.eventOrWaitTimeout.listByWorkflowRunId(runA.runId)).toEqual([
				expect.objectContaining({ workflowRunId: runA.runId, type: "timeout", signalSequence: 1 }),
			]);
			const rowA = await repos.workflowRun.getByIdWithState({
				namespaceId: namespaceRequestContext.namespaceId,
				id: runA.runId,
			});
			expect(rowA).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({ id: runA.runId, status: "queued", signalSequence: 1 }),
				})
			);

			expect(await repos.eventOrWaitTimeout.listByWorkflowRunId(runB.runId)).toEqual([
				expect.objectContaining({ workflowRunId: runB.runId, type: "timeout", signalSequence: 1 }),
			]);
			const rowB = await repos.workflowRun.getByIdWithState({
				namespaceId: namespaceRequestContext.namespaceId,
				id: runB.runId,
			});
			expect(rowB).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({ id: runB.runId, status: "queued", signalSequence: 1 }),
					state: { status: "queued", reason: "event_wait_timeout" },
				})
			);
		}));
});
