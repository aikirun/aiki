import { asNonEmptyArray } from "@aikirun/lib/collection/array";
import { noopLogger } from "@aikirun/lib/logger";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import { inMemoryTimerPriorityQueue } from "@aikirun/memory";
import { describe, expect, test } from "vitest";

import { processImminentFixableRuns, recheckOrStallRuns } from "./imminent-fixable-runs";
import { defaultServerRuntimeConfig } from "../config/runtime";
import type { Repositories } from "../infra/db/types";
import { computeRank } from "../lib/rank";
import type { DaemonContext } from "../middleware/context";
import { END_OF_TIME, withFakeClock } from "../testing/clock";
import { namespaceRequestContextFactory } from "../testing/data-factory/middleware/context";
import { createDaemonHarness } from "../testing/harness";
import { claimRun, seedAwaitingFixRun, seedClaimedRun, transitionRunToAwaitingFix } from "../testing/seed/run";
import { seedAwaitingFixRunWithTasks } from "../testing/seed/task";

const withHarness = createDaemonHarness();

const namespaceRequestContext = namespaceRequestContextFactory.build();

const startedAwaitingFixAt = 1_000_000 as TimestampMs;
const MAX_AGE_MS = 1 * 60 * 60 * 1000;

const { republishBackoff } = defaultServerRuntimeConfig.daemons.publishPendingOutboxEntries;

describe("processImminentFixableRuns", () => {
	test("queues a run whose recheck is due", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, nextAttemptAt, revisionWhenSuspended } = await seedAwaitingFixRun(
				{ daemonContext: context, namespaceRequestContext, repos, publisher },
				{ startedAwaitingFixAt }
			);

			await withFakeClock(nextAttemptAt, () =>
				processImminentFixableRuns(
					context,
					{ repos },
					{
						pageSize: 100,
						lookaheadWindowMs: 0,
						overshootMs: 0,
						republishBackoff,
						maxAgeMs: MAX_AGE_MS,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				)
			);

			expect(
				await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
			).toEqual({
				run: expect.objectContaining({ id: runId, status: "queued", revision: revisionWhenSuspended + 1 }),
				state: { status: "queued", reason: "recheck" },
			});
		}));

	test("charges no execution attempt", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, nextAttemptAt, revisionWhenSuspended, attemptsWhenClaimed } = await seedAwaitingFixRun(
				{ daemonContext: context, namespaceRequestContext, repos, publisher },
				{ startedAwaitingFixAt }
			);

			await withFakeClock(nextAttemptAt, () =>
				processImminentFixableRuns(
					context,
					{ repos },
					{
						pageSize: 100,
						lookaheadWindowMs: 0,
						overshootMs: 0,
						republishBackoff,
						maxAgeMs: MAX_AGE_MS,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				)
			);

			expect(
				await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
			).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({ id: runId, status: "queued", attempts: attemptsWhenClaimed }),
				})
			);
			expect(await repos.workflowRunOrTaskStateTransition.listByRunId(runId, 100)).toEqual(
				expect.objectContaining({
					rows: expect.arrayContaining([
						expect.objectContaining({
							workflowRunId: runId,
							type: "workflow_run",
							revision: revisionWhenSuspended + 1,
							attempt: attemptsWhenClaimed,
							state: { status: "queued", reason: "recheck" },
						}),
					]),
				})
			);
		}));

	test("keeps when the run it queues started awaiting a fix", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, nextAttemptAt } = await seedAwaitingFixRun(
				{ daemonContext: context, namespaceRequestContext, repos, publisher },
				{ startedAwaitingFixAt }
			);

			await withFakeClock(nextAttemptAt, () =>
				processImminentFixableRuns(
					context,
					{ repos },
					{
						pageSize: 100,
						lookaheadWindowMs: 0,
						overshootMs: 0,
						republishBackoff,
						maxAgeMs: MAX_AGE_MS,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				)
			);

			expect(
				await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
			).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({ id: runId, status: "queued", startedAwaitingFixAt }),
				})
			);
		}));

	test("creates a pending outbox row ranked at the recheck time and the run's priority", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, nextAttemptAt } = await seedAwaitingFixRun(
				{ daemonContext: context, namespaceRequestContext, repos, publisher },
				{ startedAwaitingFixAt },
				{ options: { priority: 2 } }
			);
			expect(
				await repos.workflowRunOutbox.getByWorkflowRunId({
					namespaceId: namespaceRequestContext.namespaceId,
					workflowRunId: runId,
				})
			).toBeNull();

			await withFakeClock(nextAttemptAt, () =>
				processImminentFixableRuns(
					context,
					{ repos },
					{
						pageSize: 100,
						lookaheadWindowMs: 0,
						overshootMs: 0,
						republishBackoff,
						maxAgeMs: MAX_AGE_MS,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				)
			);

			const recheckRank = computeRank({ dueAt: nextAttemptAt, priority: 2 });
			expect(
				await repos.workflowRunOutbox.getByWorkflowRunId({
					namespaceId: namespaceRequestContext.namespaceId,
					workflowRunId: runId,
				})
			).toEqual(
				expect.objectContaining({
					workflowRunId: runId,
					status: "pending",
					rank: recheckRank,
					nextPublishAttemptRank: recheckRank,
				})
			);
		}));

	test("publishes the new outbox row when a publisher is wired", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, nextAttemptAt } = await seedAwaitingFixRun(
				{ daemonContext: context, namespaceRequestContext, repos, publisher },
				{ startedAwaitingFixAt }
			);

			await withFakeClock(nextAttemptAt, () =>
				processImminentFixableRuns(
					context,
					{ repos, publisher },
					{
						pageSize: 100,
						lookaheadWindowMs: 0,
						overshootMs: 0,
						republishBackoff,
						maxAgeMs: MAX_AGE_MS,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				)
			);

			expect(
				await repos.workflowRunOutbox.getByWorkflowRunId({
					namespaceId: namespaceRequestContext.namespaceId,
					workflowRunId: runId,
				})
			).toEqual(expect.objectContaining({ workflowRunId: runId, status: "published" }));
		}));

	test("leaves the tasks of a run it queues in the status they were in", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, taskIdByStatus } = await seedAwaitingFixRunWithTasks(
				{ daemonContext: context, namespaceRequestContext, repos, publisher },
				{ startedAwaitingFixAt }
			);

			await withFakeClock(startedAwaitingFixAt + MAX_AGE_MS - 1, () =>
				processImminentFixableRuns(
					context,
					{ repos },
					{
						pageSize: 100,
						lookaheadWindowMs: 0,
						overshootMs: 0,
						republishBackoff,
						maxAgeMs: MAX_AGE_MS,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				)
			);

			expect(
				await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
			).toEqual(expect.objectContaining({ state: { status: "queued", reason: "recheck" } }));
			const tasks = await repos.task.listByWorkflowRunIdsAndStatuses(runId, [
				"running",
				"awaiting_retry",
				"completed",
				"failed",
				"discarded",
			]);
			expect(tasks.map((task) => [task.status, task.id]).sort()).toEqual(Object.entries(taskIdByStatus).sort());
		}));

	test("stalls a run that has awaited a fix for exactly the age limit, with the error it was awaiting a fix for", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, error, revisionWhenSuspended, attemptsWhenClaimed } = await seedAwaitingFixRun(
				{ daemonContext: context, namespaceRequestContext, repos, publisher },
				{ startedAwaitingFixAt }
			);

			await withFakeClock(startedAwaitingFixAt + MAX_AGE_MS, () =>
				processImminentFixableRuns(
					context,
					{ repos },
					{
						pageSize: 100,
						lookaheadWindowMs: 0,
						overshootMs: 0,
						republishBackoff,
						maxAgeMs: MAX_AGE_MS,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				)
			);

			expect(
				await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
			).toEqual({
				run: expect.objectContaining({
					id: runId,
					status: "stalled",
					revision: revisionWhenSuspended + 1,
					attempts: attemptsWhenClaimed,
					startedAwaitingFixAt: null,
				}),
				state: { status: "stalled", reason: "awaiting_fix_aged_out", error },
			});
			expect(
				await repos.workflowRunOutbox.getByWorkflowRunId({
					namespaceId: namespaceRequestContext.namespaceId,
					workflowRunId: runId,
				})
			).toBeNull();
		}));

	test("leaves the tasks of a run it stalls in the status they were in", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, taskIdByStatus } = await seedAwaitingFixRunWithTasks(
				{ daemonContext: context, namespaceRequestContext, repos, publisher },
				{ startedAwaitingFixAt }
			);

			await withFakeClock(startedAwaitingFixAt + MAX_AGE_MS, () =>
				processImminentFixableRuns(
					context,
					{ repos },
					{
						pageSize: 100,
						lookaheadWindowMs: 0,
						overshootMs: 0,
						republishBackoff,
						maxAgeMs: MAX_AGE_MS,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				)
			);

			expect(
				await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
			).toEqual(
				expect.objectContaining({
					state: expect.objectContaining({ status: "stalled", reason: "awaiting_fix_aged_out" }),
				})
			);
			const tasks = await repos.task.listByWorkflowRunIdsAndStatuses(runId, [
				"running",
				"awaiting_retry",
				"completed",
				"failed",
				"discarded",
			]);
			expect(tasks.map((task) => [task.status, task.id]).sort()).toEqual(Object.entries(taskIdByStatus).sort());
		}));

	test("queues a run that is a millisecond short of the age limit", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId } = await seedAwaitingFixRun(
				{ daemonContext: context, namespaceRequestContext, repos, publisher },
				{ startedAwaitingFixAt }
			);

			await withFakeClock(startedAwaitingFixAt + MAX_AGE_MS - 1, () =>
				processImminentFixableRuns(
					context,
					{ repos },
					{
						pageSize: 100,
						lookaheadWindowMs: 0,
						overshootMs: 0,
						republishBackoff,
						maxAgeMs: MAX_AGE_MS,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				)
			);

			expect(
				await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
			).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({ id: runId, status: "queued" }),
					state: { status: "queued", reason: "recheck" },
				})
			);
		}));

	test("stalls each aged-out run with its own error, and queues the others of the same page", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const seedDeps = { daemonContext: context, namespaceRequestContext, repos, publisher };
			const agedOutRun = await seedAwaitingFixRun(seedDeps, { startedAwaitingFixAt });
			const agedOutRunWithMissingCodec = await seedClaimedRun(seedDeps);
			const missingCodecError = { name: "ClientCodecMissingError", message: "the client has no codec" };
			await transitionRunToAwaitingFix({ context: namespaceRequestContext, repos }, agedOutRunWithMissingCodec, {
				suspendedAt: startedAwaitingFixAt,
				error: missingCodecError,
			});
			const youngerRun = await seedAwaitingFixRun(seedDeps, { startedAwaitingFixAt: startedAwaitingFixAt + 1 });

			await withFakeClock(startedAwaitingFixAt + MAX_AGE_MS, () =>
				processImminentFixableRuns(
					context,
					{ repos },
					{
						pageSize: 100,
						lookaheadWindowMs: 0,
						overshootMs: 0,
						republishBackoff,
						maxAgeMs: MAX_AGE_MS,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				)
			);

			expect(
				await repos.workflowRun.getByIdWithState({
					namespaceId: namespaceRequestContext.namespaceId,
					id: agedOutRun.runId,
				})
			).toEqual(
				expect.objectContaining({
					state: { status: "stalled", reason: "awaiting_fix_aged_out", error: agedOutRun.error },
				})
			);
			expect(
				await repos.workflowRun.getByIdWithState({
					namespaceId: namespaceRequestContext.namespaceId,
					id: agedOutRunWithMissingCodec.runId,
				})
			).toEqual(
				expect.objectContaining({
					state: { status: "stalled", reason: "awaiting_fix_aged_out", error: missingCodecError },
				})
			);
			expect(
				await repos.workflowRun.getByIdWithState({
					namespaceId: namespaceRequestContext.namespaceId,
					id: youngerRun.runId,
				})
			).toEqual(expect.objectContaining({ state: { status: "queued", reason: "recheck" } }));
		}));

	test("leaves a run whose recheck is not due suspended", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, nextAttemptAt, error, revisionWhenSuspended, attemptsWhenClaimed } = await seedAwaitingFixRun(
				{ daemonContext: context, namespaceRequestContext, repos, publisher },
				{ startedAwaitingFixAt }
			);

			await withFakeClock(nextAttemptAt - 1, () =>
				processImminentFixableRuns(
					context,
					{ repos },
					{
						pageSize: 100,
						lookaheadWindowMs: 0,
						overshootMs: 0,
						republishBackoff,
						maxAgeMs: MAX_AGE_MS,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				)
			);

			expect(
				await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
			).toEqual({
				run: expect.objectContaining({
					id: runId,
					status: "awaiting_fix",
					revision: revisionWhenSuspended,
					attempts: attemptsWhenClaimed,
					startedAwaitingFixAt,
				}),
				state: { status: "awaiting_fix", nextAttemptAt, error },
			});
			expect(
				await repos.workflowRunOutbox.getByWorkflowRunId({
					namespaceId: namespaceRequestContext.namespaceId,
					workflowRunId: runId,
				})
			).toBeNull();
		}));

	test("queues the due recheck and hands the imminent one to the timer priority queue", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const seedDeps = { daemonContext: context, namespaceRequestContext, repos, publisher };
			const dueRun = await seedAwaitingFixRun(seedDeps, { startedAwaitingFixAt });
			const imminentRun = await seedAwaitingFixRun(seedDeps, { startedAwaitingFixAt: startedAwaitingFixAt + 30_000 });

			const timerPriorityQueue = inMemoryTimerPriorityQueue()({ name: "runs", logger: noopLogger });
			await withFakeClock(dueRun.nextAttemptAt, () =>
				processImminentFixableRuns(
					context,
					{ repos, timerPriorityQueue },
					{
						pageSize: 100,
						lookaheadWindowMs: 30_000,
						overshootMs: 0,
						republishBackoff,
						maxAgeMs: MAX_AGE_MS,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				)
			);

			expect(await timerPriorityQueue.popDue({ maxRank: Number.MAX_SAFE_INTEGER, limit: 10 })).toEqual([
				{ type: "recheck", id: imminentRun.runId, rank: computeRank({ dueAt: imminentRun.nextAttemptAt }) },
			]);
			expect(
				await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: dueRun.runId })
			).toEqual(expect.objectContaining({ state: { status: "queued", reason: "recheck" } }));
			expect(
				await repos.workflowRun.getByIdWithState({
					namespaceId: namespaceRequestContext.namespaceId,
					id: imminentRun.runId,
				})
			).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({
						id: imminentRun.runId,
						status: "awaiting_fix",
						revision: imminentRun.revisionWhenSuspended,
					}),
				})
			);
		}));

	test("queues every due recheck when they outnumber the page size", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const seedDeps = { daemonContext: context, namespaceRequestContext, repos, publisher };
			const suspendedRuns = [
				await seedAwaitingFixRun(seedDeps, { startedAwaitingFixAt }),
				await seedAwaitingFixRun(seedDeps, { startedAwaitingFixAt }),
				await seedAwaitingFixRun(seedDeps, { startedAwaitingFixAt }),
			];

			await withFakeClock(startedAwaitingFixAt + MAX_AGE_MS - 1, () =>
				processImminentFixableRuns(
					context,
					{ repos },
					{
						pageSize: 2,
						lookaheadWindowMs: 0,
						overshootMs: 0,
						republishBackoff,
						maxAgeMs: MAX_AGE_MS,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				)
			);

			for (const { runId } of suspendedRuns) {
				expect(
					await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
				).toEqual(expect.objectContaining({ run: expect.objectContaining({ id: runId, status: "queued" }) }));
			}
		}));
});

describe("recheckOrStallRuns", () => {
	async function listRankedRuns(context: DaemonContext, repos: Repositories) {
		const runs = await repos.workflowRun.listFixableRuns(context, END_OF_TIME, 100);
		return runs.map((run) => ({ ...run, rank: computeRank({ dueAt: run.dueAt }) }));
	}

	async function recheckRunIntoAnotherError(
		deps: { context: DaemonContext; repos: Repositories },
		runs: Awaited<ReturnType<typeof listRankedRuns>>,
		params: { runId: string; recheckedAt: number; error: { name: string; message: string } }
	) {
		const { context, repos } = deps;
		await withFakeClock(params.recheckedAt, () =>
			recheckOrStallRuns(
				context,
				repos,
				undefined,
				republishBackoff,
				asNonEmptyArray(runs.filter((run) => run.id === params.runId)),
				{ maxAgeMs: MAX_AGE_MS }
			)
		);
		const claim = await claimRun({ context: namespaceRequestContext, repos, runId: params.runId });
		return transitionRunToAwaitingFix(
			{ context: namespaceRequestContext, repos },
			{ runId: params.runId, revisionWhenClaimed: claim.revisionWhenClaimed },
			{ suspendedAt: params.recheckedAt, error: params.error }
		);
	}

	const laterError = { name: "ClientCodecMissingError", message: "the client has no codec" };

	test("leaves alone a run with no record of when it started awaiting a fix, and queues the others", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const seedDeps = { daemonContext: context, namespaceRequestContext, repos, publisher };
			const runWithoutStart = await seedAwaitingFixRun(seedDeps, { startedAwaitingFixAt });
			const runWithStart = await seedAwaitingFixRun(seedDeps, { startedAwaitingFixAt });
			const listedRuns = (await listRankedRuns(context, repos)).map((run) =>
				run.id === runWithoutStart.runId ? { ...run, startedAwaitingFixAt: null } : run
			);

			await withFakeClock(startedAwaitingFixAt + MAX_AGE_MS - 1, () =>
				recheckOrStallRuns(context, repos, undefined, republishBackoff, asNonEmptyArray(listedRuns), {
					maxAgeMs: MAX_AGE_MS,
				})
			);

			expect(
				await repos.workflowRun.getByIdWithState({
					namespaceId: namespaceRequestContext.namespaceId,
					id: runWithoutStart.runId,
				})
			).toEqual(
				expect.objectContaining({
					run: expect.objectContaining({
						id: runWithoutStart.runId,
						status: "awaiting_fix",
						revision: runWithoutStart.revisionWhenSuspended,
					}),
				})
			);
			expect(
				await repos.workflowRun.getByIdWithState({
					namespaceId: namespaceRequestContext.namespaceId,
					id: runWithStart.runId,
				})
			).toEqual(expect.objectContaining({ state: { status: "queued", reason: "recheck" } }));
		}));

	test("does not queue a run that was rechecked after the listing, and queues the others", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const seedDeps = { daemonContext: context, namespaceRequestContext, repos, publisher };
			const recheckedRun = await seedAwaitingFixRun(seedDeps, { startedAwaitingFixAt });
			const unchangedRun = await seedAwaitingFixRun(seedDeps, { startedAwaitingFixAt });
			const listedRuns = await listRankedRuns(context, repos);
			expect(listedRuns.map((run) => run.id).sort()).toEqual([recheckedRun.runId, unchangedRun.runId].sort());

			const { revisionWhenSuspended } = await recheckRunIntoAnotherError({ context, repos }, listedRuns, {
				runId: recheckedRun.runId,
				recheckedAt: recheckedRun.nextAttemptAt,
				error: laterError,
			});

			await withFakeClock(startedAwaitingFixAt + MAX_AGE_MS - 1, () =>
				recheckOrStallRuns(context, repos, undefined, republishBackoff, asNonEmptyArray(listedRuns), {
					maxAgeMs: MAX_AGE_MS,
				})
			);

			expect(
				await repos.workflowRun.getByIdWithState({
					namespaceId: namespaceRequestContext.namespaceId,
					id: recheckedRun.runId,
				})
			).toEqual({
				run: expect.objectContaining({
					id: recheckedRun.runId,
					status: "awaiting_fix",
					revision: revisionWhenSuspended,
					startedAwaitingFixAt,
				}),
				state: expect.objectContaining({ status: "awaiting_fix", error: laterError }),
			});
			expect(
				await repos.workflowRunOutbox.getByWorkflowRunId({
					namespaceId: namespaceRequestContext.namespaceId,
					workflowRunId: recheckedRun.runId,
				})
			).toBeNull();
			expect(
				await repos.workflowRun.getByIdWithState({
					namespaceId: namespaceRequestContext.namespaceId,
					id: unchangedRun.runId,
				})
			).toEqual(expect.objectContaining({ state: { status: "queued", reason: "recheck" } }));
		}));

	test("does not stall a run that was rechecked after the listing, and stalls the others", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const seedDeps = { daemonContext: context, namespaceRequestContext, repos, publisher };
			const recheckedRun = await seedAwaitingFixRun(seedDeps, { startedAwaitingFixAt });
			const unchangedRun = await seedAwaitingFixRun(seedDeps, { startedAwaitingFixAt });
			const listedRuns = await listRankedRuns(context, repos);
			expect(listedRuns.map((run) => run.id).sort()).toEqual([recheckedRun.runId, unchangedRun.runId].sort());

			const { revisionWhenSuspended } = await recheckRunIntoAnotherError({ context, repos }, listedRuns, {
				runId: recheckedRun.runId,
				recheckedAt: recheckedRun.nextAttemptAt,
				error: laterError,
			});

			await withFakeClock(startedAwaitingFixAt + MAX_AGE_MS, () =>
				recheckOrStallRuns(context, repos, undefined, republishBackoff, asNonEmptyArray(listedRuns), {
					maxAgeMs: MAX_AGE_MS,
				})
			);

			expect(
				await repos.workflowRun.getByIdWithState({
					namespaceId: namespaceRequestContext.namespaceId,
					id: recheckedRun.runId,
				})
			).toEqual({
				run: expect.objectContaining({
					id: recheckedRun.runId,
					status: "awaiting_fix",
					revision: revisionWhenSuspended,
					startedAwaitingFixAt,
				}),
				state: expect.objectContaining({ status: "awaiting_fix", error: laterError }),
			});
			expect(
				await repos.workflowRunOutbox.getByWorkflowRunId({
					namespaceId: namespaceRequestContext.namespaceId,
					workflowRunId: recheckedRun.runId,
				})
			).toBeNull();
			expect(
				await repos.workflowRun.getByIdWithState({
					namespaceId: namespaceRequestContext.namespaceId,
					id: unchangedRun.runId,
				})
			).toEqual(
				expect.objectContaining({
					state: { status: "stalled", reason: "awaiting_fix_aged_out", error: unchangedRun.error },
				})
			);
		}));
});
