import { createBinaryLatch, settleWithin } from "@aikirun/lib/async";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import { describe, expect, test } from "vitest";

import { processImminentSleepElapsedRuns } from "./imminent-sleep-elapsed-runs";
import { recoverOverdueOutboxEntries } from "./recover-overdue-outbox-entries";
import { defaultServerRuntimeConfig } from "../config/runtime";
import type { Repositories, TxRepositories } from "../infra/db/types";
import { createWorkflowRunStateMachine } from "../service/state-machine/workflow-run-state-machine";
import { createWorkflowRunOutboxService } from "../service/workflow-run-outbox-service";
import { withFakeClock } from "../testing/clock";
import { handlerConfigProvider } from "../testing/config";
import { namespaceRequestContextFactory } from "../testing/data-factory/middleware/context";
import { createDaemonHarness, withRepos } from "../testing/harness";
import { allowsConcurrentWriteTransactions } from "../testing/infra/db/transaction";
import {
	claimRun,
	completeRun,
	seedClaimedRun,
	seedPublishedRun,
	seedQueuedRun,
	seedSleepingRun,
} from "../testing/seed/run";
import { seedTaskInEachStatusOnRun } from "../testing/seed/task";

const withHarness = createDaemonHarness();

const namespaceRequestContext = namespaceRequestContextFactory.build();

// -1 makes every claimed row stale by arithmetic (claimedAt < now + 1 always holds), so tests
// never depend on real time elapsing between the claim and the daemon run.
const EVERY_CLAIM_IS_STALE_MS = -1;
const ONE_MINUTE_MS = 60 * 1000;
const ONE_HOUR_MS = 1 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

const EPOCH_MS = 1 as TimestampMs;

describe("recoverOverdueOutboxEntries", () => {
	describe("stale claimed rows", () => {
		test("returns the stale claimed outbox row to pending with its delivery holds cleared", () =>
			withHarness(async (deps) => {
				const { context, repos } = deps;
				const { runId, outboxRowId } = await seedClaimedRun({
					daemonContext: deps.context,
					namespaceRequestContext,
					publisher: deps.publisher,
					repos: deps.repos,
				});

				expect(await repos.workflowRunOutbox.listPending(context, 100)).toEqual([]);

				const originalRank = (
					await repos.workflowRunOutbox.getByWorkflowRunId({
						namespaceId: namespaceRequestContext.namespaceId,
						workflowRunId: runId,
					})
				)?.rank;
				expect(originalRank).toBeGreaterThan(0);

				await recoverOverdueOutboxEntries(
					context,
					{ repos },
					{
						claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
						maxAgeMs: ONE_DAY_MS,
						pageSize: 100,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				);

				const pendingRows = await repos.workflowRunOutbox.listPending(context, 100);
				expect(pendingRows).toEqual([
					expect.objectContaining({
						id: outboxRowId,
						workflowRunId: runId,
						claimedAt: null,
						nextPublishAttemptRank: originalRank,
					}),
				]);
			}));

		test("preserves firstPublishedAt so the republish backoff curve survives recovery", () =>
			withHarness(async (deps) => {
				const { context, repos } = deps;
				const { runId, outboxRowId } = await seedClaimedRun({
					daemonContext: deps.context,
					namespaceRequestContext,
					publisher: deps.publisher,
					repos: deps.repos,
				});

				const claimedRows = await repos.workflowRunOutbox.listStaleClaimed(context, {
					claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
					limit: 100,
				});
				expect(claimedRows).toHaveLength(1);
				const firstPublishedAt = claimedRows[0]?.firstPublishedAt;
				expect(firstPublishedAt).toBeGreaterThan(0);

				await recoverOverdueOutboxEntries(
					context,
					{ repos },
					{
						claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
						maxAgeMs: ONE_DAY_MS,
						pageSize: 100,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				);

				expect(await repos.workflowRunOutbox.listPending(context, 100)).toEqual([
					expect.objectContaining({ id: outboxRowId, workflowRunId: runId, firstPublishedAt }),
				]);
			}));

		test("releases the abandoned run to queued with reason recovered", () =>
			withHarness(async (deps) => {
				const { context, repos } = deps;
				const { runId } = await seedClaimedRun({
					daemonContext: deps.context,
					namespaceRequestContext,
					publisher: deps.publisher,
					repos: deps.repos,
				});

				await recoverOverdueOutboxEntries(
					context,
					{ repos },
					{
						claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
						maxAgeMs: ONE_DAY_MS,
						pageSize: 100,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				);

				const run = await repos.workflowRun.getByIdWithState({
					namespaceId: namespaceRequestContext.namespaceId,
					id: runId,
				});
				expect(run).toEqual(
					expect.objectContaining({
						run: expect.objectContaining({
							id: runId,
							status: "queued",
						}),
						state: { status: "queued", reason: "recovery" },
					})
				);
			}));

		test("bumps the run revision so a lost worker's next write is fenced", () =>
			withHarness(async (deps) => {
				const { context, repos } = deps;
				const { runId, revisionWhenClaimed } = await seedClaimedRun({
					daemonContext: deps.context,
					namespaceRequestContext,
					publisher: deps.publisher,
					repos: deps.repos,
				});

				await recoverOverdueOutboxEntries(
					context,
					{ repos },
					{
						claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
						maxAgeMs: ONE_DAY_MS,
						pageSize: 100,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				);

				const run = await repos.workflowRun.getByIdWithState({
					namespaceId: namespaceRequestContext.namespaceId,
					id: runId,
				});
				expect(run).toEqual(expect.objectContaining({ run: expect.objectContaining({ id: runId, status: "queued" }) }));
				expect(run?.run.revision).toBeGreaterThan(revisionWhenClaimed);
			}));

		test("charges no execution attempt for the lost claim", () =>
			withHarness(async (deps) => {
				const { context, repos } = deps;
				const { runId, attemptsWhenClaimed } = await seedClaimedRun({
					daemonContext: deps.context,
					namespaceRequestContext,
					publisher: deps.publisher,
					repos: deps.repos,
				});

				await recoverOverdueOutboxEntries(
					context,
					{ repos },
					{
						claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
						maxAgeMs: ONE_DAY_MS,
						pageSize: 100,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				);

				const run = await repos.workflowRun.getByIdWithState({
					namespaceId: namespaceRequestContext.namespaceId,
					id: runId,
				});
				expect(run).toEqual(
					expect.objectContaining({ run: expect.objectContaining({ id: runId, attempts: attemptsWhenClaimed }) })
				);
			}));

		test("leaves a fresh claim untouched", () =>
			withHarness(async (deps) => {
				const { context, repos } = deps;
				const { runId, outboxRowId } = await seedClaimedRun({
					daemonContext: deps.context,
					namespaceRequestContext,
					publisher: deps.publisher,
					repos: deps.repos,
				});

				await recoverOverdueOutboxEntries(
					context,
					{ repos },
					{
						claimIdleTimeoutMs: ONE_HOUR_MS,
						maxAgeMs: ONE_DAY_MS,
						pageSize: 100,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				);

				expect(await repos.workflowRunOutbox.listPending(context, 100)).toHaveLength(0);
				expect(
					await repos.workflowRunOutbox.listStaleClaimed(context, {
						claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
						limit: 100,
					})
				).toEqual([expect.objectContaining({ id: outboxRowId, workflowRunId: runId })]);
			}));

		test("leaves a refreshed claim untouched", () =>
			withHarness(async (deps) => {
				const { context, repos } = deps;
				const { runId, outboxRowId } = await withFakeClock(EPOCH_MS, () =>
					seedClaimedRun({
						daemonContext: deps.context,
						namespaceRequestContext,
						publisher: deps.publisher,
						repos: deps.repos,
					})
				);

				// The epoch-old claim is initially recoverable.
				expect(
					await repos.workflowRunOutbox.listStaleClaimed(context, { claimIdleTimeoutMs: ONE_HOUR_MS, limit: 100 })
				).toEqual([expect.objectContaining({ id: outboxRowId, workflowRunId: runId })]);

				const outboxService = createWorkflowRunOutboxService({ repos });
				await outboxService.refreshClaim(namespaceRequestContext, runId);

				await recoverOverdueOutboxEntries(
					context,
					{ repos },
					{
						claimIdleTimeoutMs: ONE_HOUR_MS,
						maxAgeMs: ONE_DAY_MS,
						pageSize: 100,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				);

				expect(await repos.workflowRunOutbox.listPending(context, 100)).toHaveLength(0);
				expect(
					await repos.workflowRunOutbox.listStaleClaimed(context, {
						claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
						limit: 100,
					})
				).toEqual([expect.objectContaining({ id: outboxRowId, workflowRunId: runId })]);
			}));

		test("leaves a claim untouched when it is refreshed after being listed as stale", () =>
			withHarness(async (deps) => {
				const { context, repos } = deps;
				const { runId, outboxRowId, revisionWhenClaimed } = await withFakeClock(EPOCH_MS, () =>
					seedClaimedRun({
						daemonContext: deps.context,
						namespaceRequestContext,
						publisher: deps.publisher,
						repos: deps.repos,
					})
				);

				// The epoch-old claim is initially recoverable.
				expect(
					await repos.workflowRunOutbox.listStaleClaimed(context, { claimIdleTimeoutMs: ONE_HOUR_MS, limit: 100 })
				).toEqual([expect.objectContaining({ id: outboxRowId, workflowRunId: runId })]);

				const staleClaimsListed = createBinaryLatch();
				const continueRecovery = createBinaryLatch();

				const reposPausingAfterListing: Repositories = {
					...repos,
					workflowRunOutbox: {
						...repos.workflowRunOutbox,
						listStaleClaimed: async (listContext, params) => {
							const staleClaims = await repos.workflowRunOutbox.listStaleClaimed(listContext, params);
							staleClaimsListed.signal();
							await continueRecovery.wait();
							return staleClaims;
						},
					},
				};

				const recoveryPromise = recoverOverdueOutboxEntries(
					context,
					{ repos: reposPausingAfterListing },
					{
						claimIdleTimeoutMs: ONE_HOUR_MS,
						maxAgeMs: ONE_DAY_MS,
						pageSize: 100,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				);
				await staleClaimsListed.wait();

				const outboxService = createWorkflowRunOutboxService({ repos });
				await outboxService.refreshClaim(namespaceRequestContext, runId);

				continueRecovery.signal();
				await recoveryPromise;

				expect(
					await repos.workflowRunOutbox.getByWorkflowRunId({
						namespaceId: namespaceRequestContext.namespaceId,
						workflowRunId: runId,
					})
				).toEqual(expect.objectContaining({ id: outboxRowId, status: "claimed" }));
				expect(
					await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
				).toEqual(
					expect.objectContaining({
						run: expect.objectContaining({ id: runId, status: "running", revision: revisionWhenClaimed }),
					})
				);
			}));

		test.skipIf(!allowsConcurrentWriteTransactions())(
			"waits for a cancel that has locked the run, and leaves the run cancelled",
			() =>
				withHarness(async (deps) =>
					withRepos(async (secondaryRepos) => {
						const { context, repos } = deps;
						const { runId } = await seedClaimedRun({
							daemonContext: deps.context,
							namespaceRequestContext,
							publisher: deps.publisher,
							repos: deps.repos,
						});

						const cancelReadRun = createBinaryLatch();
						const commitCancel = createBinaryLatch();
						const cancellationPromise = repos.transaction(async (txRepos) => {
							const pausingTxRepos: TxRepositories = {
								...txRepos,
								workflowRun: {
									...txRepos.workflowRun,
									getByIdWithState: async (filter, options) => {
										const runWithState = await txRepos.workflowRun.getByIdWithState(filter, options);
										cancelReadRun.signal();
										await commitCancel.wait();
										return runWithState;
									},
								},
							};
							return createWorkflowRunStateMachine({
								repos,
								configProvider: handlerConfigProvider,
							}).transitionState(
								namespaceRequestContext,
								{ type: "pessimistic", id: runId, state: { status: "cancelled" } },
								pausingTxRepos
							);
						});
						await cancelReadRun.wait();

						const recoveryPromise = recoverOverdueOutboxEntries(
							context,
							{ repos: secondaryRepos },
							{
								claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
								maxAgeMs: ONE_DAY_MS,
								pageSize: 100,
								chunk: { size: 100, maxConcurrency: 10 },
							}
						);
						// Gives the recovery time to reach the database while the cancel still holds the run.
						expect(await settleWithin(recoveryPromise, 100)).toBe(false);

						commitCancel.signal();
						await cancellationPromise;
						await recoveryPromise;

						expect(
							await repos.workflowRunOutbox.getByWorkflowRunId({
								namespaceId: namespaceRequestContext.namespaceId,
								workflowRunId: runId,
							})
						).toBeNull();
						expect(
							await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
						).toEqual(
							expect.objectContaining({
								run: expect.objectContaining({ id: runId, status: "cancelled" }),
								state: { status: "cancelled" },
							})
						);
					})
				)
		);
	});

	describe("publishable rows", () => {
		test("returns a publishable row to pending with firstPublishedAt preserved", () =>
			withHarness(async (deps) => {
				const { context, repos } = deps;
				const { runId, outboxRowId } = await withFakeClock(EPOCH_MS, () =>
					seedPublishedRun({
						daemonContext: deps.context,
						namespaceRequestContext,
						publisher: deps.publisher,
						repos: deps.repos,
					})
				);

				const publishableRows = await repos.workflowRunOutbox.listDueForRepublish(context, { limit: 100 });
				expect(publishableRows).toHaveLength(1);
				const originalFirstPublishedAt = publishableRows[0]?.firstPublishedAt;
				const originalRank = publishableRows[0]?.rank;
				expect(originalFirstPublishedAt).toBeGreaterThan(0);
				expect(originalRank).toBeDefined();

				await recoverOverdueOutboxEntries(
					context,
					{ repos },
					{
						claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
						maxAgeMs: ONE_DAY_MS,
						pageSize: 100,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				);

				const pendingRows = await repos.workflowRunOutbox.listPending(context, 100);
				expect(pendingRows).toEqual([
					expect.objectContaining({
						id: outboxRowId,
						workflowRunId: runId,
						firstPublishedAt: originalFirstPublishedAt,
						nextPublishAttemptRank: originalRank,
					}),
				]);
			}));
	});

	describe("over-age stale claimed rows", () => {
		test("stalls a stale claimed run past maxAgeMs, bumps revision, charges no attempt, and deletes its outbox row", () =>
			withHarness(async (deps) => {
				const { context, repos, publisher } = deps;
				const { runId, revisionWhenClaimed, attemptsWhenClaimed } = await withFakeClock(EPOCH_MS, () =>
					seedClaimedRun({ daemonContext: context, namespaceRequestContext, publisher, repos })
				);

				await recoverOverdueOutboxEntries(
					context,
					{ repos },
					{
						claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
						maxAgeMs: ONE_MINUTE_MS,
						pageSize: 100,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				);

				expect(
					await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
				).toEqual(
					expect.objectContaining({
						run: expect.objectContaining({
							id: runId,
							status: "stalled",
							revision: revisionWhenClaimed + 1,
							attempts: attemptsWhenClaimed,
						}),
						state: { status: "stalled", reason: "aged_out" },
					})
				);
				expect(await repos.workflowRunOrTaskStateTransition.listByRunId(runId, 1)).toEqual(
					expect.objectContaining({
						rows: [
							expect.objectContaining({
								workflowRunId: runId,
								type: "workflow_run",
								revision: revisionWhenClaimed + 1,
								attempt: attemptsWhenClaimed,
								state: { status: "stalled", reason: "aged_out" },
							}),
						],
					})
				);
				expect(
					await repos.workflowRunOutbox.getByWorkflowRunId({
						namespaceId: namespaceRequestContext.namespaceId,
						workflowRunId: runId,
					})
				).toBeNull();
			}));

		test("stalls a stale claimed run exactly at maxAgeMs", () =>
			withHarness(async (deps) => {
				const { context, repos, publisher } = deps;
				const scannedAt = 1_000_000;
				const cutoffAt = scannedAt - ONE_MINUTE_MS;
				const { runId } = await withFakeClock(cutoffAt, () =>
					seedClaimedRun({ daemonContext: context, namespaceRequestContext, publisher, repos })
				);

				await withFakeClock(scannedAt, () =>
					recoverOverdueOutboxEntries(
						context,
						{ repos },
						{
							claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
							maxAgeMs: ONE_MINUTE_MS,
							pageSize: 100,
							chunk: { size: 100, maxConcurrency: 10 },
						}
					)
				);

				expect(
					await repos.workflowRun.getByIdWithState({
						namespaceId: namespaceRequestContext.namespaceId,
						id: runId,
					})
				).toEqual(expect.objectContaining({ run: expect.objectContaining({ id: runId, status: "stalled" }) }));
				expect(
					await repos.workflowRunOutbox.getByWorkflowRunId({
						namespaceId: namespaceRequestContext.namespaceId,
						workflowRunId: runId,
					})
				).toBeNull();
			}));

		test("releases a stale claimed run one millisecond newer than maxAgeMs", () =>
			withHarness(async (deps) => {
				const { context, repos, publisher } = deps;
				const scannedAt = 1_000_000;
				const cutoffAt = scannedAt - ONE_MINUTE_MS;
				const { runId, revisionWhenClaimed, outboxRowId } = await withFakeClock(cutoffAt + 1, () =>
					seedClaimedRun({ daemonContext: context, namespaceRequestContext, publisher, repos })
				);

				await withFakeClock(scannedAt, () =>
					recoverOverdueOutboxEntries(
						context,
						{ repos },
						{
							claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
							maxAgeMs: ONE_MINUTE_MS,
							pageSize: 100,
							chunk: { size: 100, maxConcurrency: 10 },
						}
					)
				);

				expect(
					await repos.workflowRun.getByIdWithState({
						namespaceId: namespaceRequestContext.namespaceId,
						id: runId,
					})
				).toEqual(
					expect.objectContaining({
						run: expect.objectContaining({
							id: runId,
							status: "queued",
							revision: revisionWhenClaimed + 1,
						}),
						state: { status: "queued", reason: "recovery" },
					})
				);
				expect(
					await repos.workflowRunOutbox.getByWorkflowRunId({
						namespaceId: namespaceRequestContext.namespaceId,
						workflowRunId: runId,
					})
				).toEqual(expect.objectContaining({ id: outboxRowId, status: "pending" }));
			}));

		test("stalls a stale claimed run whose worker died before transitioning the run to running", () =>
			withHarness(async (deps) => {
				const { context, repos } = deps;
				const { runId, workflowSource, workflowName, workflowVersionId, revisionWhenQueued } = await withFakeClock(
					EPOCH_MS,
					() => seedQueuedRun({ daemonContext: context, namespaceRequestContext, repos })
				);
				const outboxService = createWorkflowRunOutboxService({ repos });
				await withFakeClock(EPOCH_MS, () =>
					outboxService.claimReady(namespaceRequestContext, {
						workflows: [{ source: workflowSource, name: workflowName, versionId: workflowVersionId }],
						limit: 10,
					})
				);

				await recoverOverdueOutboxEntries(
					context,
					{ repos },
					{
						claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
						maxAgeMs: ONE_MINUTE_MS,
						pageSize: 100,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				);

				expect(
					await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
				).toEqual(
					expect.objectContaining({
						run: expect.objectContaining({
							id: runId,
							status: "stalled",
							revision: revisionWhenQueued + 1,
						}),
						state: { status: "stalled", reason: "aged_out" },
					})
				);
				expect(
					await repos.workflowRunOutbox.getByWorkflowRunId({
						namespaceId: namespaceRequestContext.namespaceId,
						workflowRunId: runId,
					})
				).toBeNull();
			}));

		test("discards running and awaiting_retry tasks on the stalled run and keeps completed and failed ones", () =>
			withHarness(async (deps) => {
				const { context, repos, publisher } = deps;
				const seeded = await withFakeClock(EPOCH_MS, () =>
					seedClaimedRun({ daemonContext: context, namespaceRequestContext, publisher, repos })
				);
				const { taskIdByStatus } = await seedTaskInEachStatusOnRun({ repos, namespaceRequestContext }, seeded);

				await recoverOverdueOutboxEntries(
					context,
					{ repos },
					{
						claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
						maxAgeMs: ONE_MINUTE_MS,
						pageSize: 100,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				);

				const discardedTasks = await repos.task.listByWorkflowRunIdsAndStatuses(seeded.runId, ["discarded"]);
				expect(discardedTasks.map((task) => task.id).sort()).toEqual(
					[taskIdByStatus.running, taskIdByStatus.awaiting_retry].sort()
				);
				expect(await repos.task.listByWorkflowRunIdsAndStatuses(seeded.runId, ["completed"])).toEqual([
					expect.objectContaining({ id: taskIdByStatus.completed, status: "completed" }),
				]);
				expect(await repos.task.listByWorkflowRunIdsAndStatuses(seeded.runId, ["failed"])).toEqual([
					expect.objectContaining({ id: taskIdByStatus.failed, status: "failed" }),
				]);
			}));

		test("never stalls an aged-out run whose worker keeps refreshing its claim", () =>
			withHarness(async (deps) => {
				const { context, repos, publisher } = deps;
				const { runId, revisionWhenClaimed, outboxRowId } = await withFakeClock(EPOCH_MS, () =>
					seedClaimedRun({ daemonContext: context, namespaceRequestContext, publisher, repos })
				);

				const outboxService = createWorkflowRunOutboxService({ repos });
				await outboxService.refreshClaim(namespaceRequestContext, runId);

				await recoverOverdueOutboxEntries(
					context,
					{ repos },
					{
						claimIdleTimeoutMs: ONE_HOUR_MS,
						maxAgeMs: ONE_MINUTE_MS,
						pageSize: 100,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				);

				expect(
					await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
				).toEqual(
					expect.objectContaining({
						run: expect.objectContaining({ id: runId, status: "running", revision: revisionWhenClaimed }),
					})
				);
				expect(
					await repos.workflowRunOutbox.getByWorkflowRunId({
						namespaceId: namespaceRequestContext.namespaceId,
						workflowRunId: runId,
					})
				).toEqual(expect.objectContaining({ id: outboxRowId, status: "claimed" }));
			}));

		test("leaves alone an aged-out run whose claim is refreshed after listing, while stalling another", () =>
			withHarness(async (deps) => {
				const { context, repos, publisher } = deps;
				const refreshedAfterListing = await withFakeClock(EPOCH_MS, () =>
					seedClaimedRun({ daemonContext: context, namespaceRequestContext, publisher, repos })
				);
				const abandonedRun = await withFakeClock(EPOCH_MS, () =>
					seedClaimedRun({ daemonContext: context, namespaceRequestContext, publisher, repos })
				);

				const staleClaimsListed = createBinaryLatch();
				const continueRecovery = createBinaryLatch();

				const reposPausingAfterListing: Repositories = {
					...repos,
					workflowRunOutbox: {
						...repos.workflowRunOutbox,
						listStaleClaimed: async (listContext, params) => {
							const staleClaims = await repos.workflowRunOutbox.listStaleClaimed(listContext, params);
							staleClaimsListed.signal();
							await continueRecovery.wait();
							return staleClaims;
						},
					},
				};

				const recoveryPromise = recoverOverdueOutboxEntries(
					context,
					{ repos: reposPausingAfterListing },
					{
						claimIdleTimeoutMs: ONE_HOUR_MS,
						maxAgeMs: ONE_MINUTE_MS,
						pageSize: 100,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				);
				await staleClaimsListed.wait();

				const outboxService = createWorkflowRunOutboxService({ repos });
				await outboxService.refreshClaim(namespaceRequestContext, refreshedAfterListing.runId);

				continueRecovery.signal();
				await recoveryPromise;

				expect(
					await repos.workflowRun.getByIdWithState({
						namespaceId: namespaceRequestContext.namespaceId,
						id: refreshedAfterListing.runId,
					})
				).toEqual(
					expect.objectContaining({
						run: expect.objectContaining({
							id: refreshedAfterListing.runId,
							status: "running",
							revision: refreshedAfterListing.revisionWhenClaimed,
						}),
					})
				);
				expect(
					await repos.workflowRunOutbox.getByWorkflowRunId({
						namespaceId: namespaceRequestContext.namespaceId,
						workflowRunId: refreshedAfterListing.runId,
					})
				).toEqual(expect.objectContaining({ id: refreshedAfterListing.outboxRowId, status: "claimed" }));
				expect(
					await repos.workflowRun.getByIdWithState({
						namespaceId: namespaceRequestContext.namespaceId,
						id: abandonedRun.runId,
					})
				).toEqual(
					expect.objectContaining({ run: expect.objectContaining({ id: abandonedRun.runId, status: "stalled" }) })
				);
			}));

		test("leaves alone an aged-out run that completes after listing, while stalling another", () =>
			withHarness(async (deps) => {
				const { context, repos, publisher } = deps;
				const completedAfterListing = await withFakeClock(EPOCH_MS, () =>
					seedClaimedRun({ daemonContext: context, namespaceRequestContext, publisher, repos })
				);
				const abandonedRun = await withFakeClock(EPOCH_MS, () =>
					seedClaimedRun({ daemonContext: context, namespaceRequestContext, publisher, repos })
				);

				const staleClaimsListed = createBinaryLatch();
				const continueRecovery = createBinaryLatch();

				const reposPausingAfterListing: Repositories = {
					...repos,
					workflowRunOutbox: {
						...repos.workflowRunOutbox,
						listStaleClaimed: async (listContext, params) => {
							const staleClaims = await repos.workflowRunOutbox.listStaleClaimed(listContext, params);
							staleClaimsListed.signal();
							await continueRecovery.wait();
							return staleClaims;
						},
					},
				};

				const recoveryPromise = recoverOverdueOutboxEntries(
					context,
					{ repos: reposPausingAfterListing },
					{
						claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
						maxAgeMs: ONE_MINUTE_MS,
						pageSize: 100,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				);
				await staleClaimsListed.wait();

				await completeRun({
					context: namespaceRequestContext,
					repos,
					runId: completedAfterListing.runId,
					expectedRevision: completedAfterListing.revisionWhenClaimed,
				});

				continueRecovery.signal();
				await recoveryPromise;

				expect(
					await repos.workflowRun.getByIdWithState({
						namespaceId: namespaceRequestContext.namespaceId,
						id: completedAfterListing.runId,
					})
				).toEqual(
					expect.objectContaining({
						run: expect.objectContaining({ id: completedAfterListing.runId, status: "completed" }),
					})
				);
				expect(
					await repos.workflowRun.getByIdWithState({
						namespaceId: namespaceRequestContext.namespaceId,
						id: abandonedRun.runId,
					})
				).toEqual(
					expect.objectContaining({ run: expect.objectContaining({ id: abandonedRun.runId, status: "stalled" }) })
				);
			}));

		test("stalls a bouncing run once maxAgeMs has elapsed since it was queued", () =>
			withHarness(async (deps) => {
				const { context, repos, publisher } = deps;
				const queuedAt = 1_000_000;
				const { runId, outboxRowId } = await withFakeClock(queuedAt, () =>
					seedClaimedRun({ daemonContext: context, namespaceRequestContext, publisher, repos })
				);

				// Before maxAgeMs: recovery returns the run to queued/pending, keeping its original outbox row.
				await withFakeClock(queuedAt + ONE_MINUTE_MS - 1, () =>
					recoverOverdueOutboxEntries(
						context,
						{ repos },
						{
							claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
							maxAgeMs: ONE_MINUTE_MS,
							pageSize: 100,
							chunk: { size: 100, maxConcurrency: 10 },
						}
					)
				);

				// Another worker claims the recovered run immediately.
				const { revisionWhenClaimed: secondClaimRevision } = await withFakeClock(queuedAt + ONE_MINUTE_MS - 1, () =>
					claimRun({
						context: namespaceRequestContext,
						repos,
						runId,
					})
				);
				expect(
					await repos.workflowRunOutbox.getByWorkflowRunId({
						namespaceId: namespaceRequestContext.namespaceId,
						workflowRunId: runId,
					})
				).toEqual(expect.objectContaining({ id: outboxRowId, status: "claimed" }));

				// Once maxAgeMs has elapsed from the original queue time, recovery stalls the bouncing run.
				await withFakeClock(queuedAt + ONE_MINUTE_MS, () =>
					recoverOverdueOutboxEntries(
						context,
						{ repos },
						{
							claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
							maxAgeMs: ONE_MINUTE_MS,
							pageSize: 100,
							chunk: { size: 100, maxConcurrency: 10 },
						}
					)
				);

				expect(
					await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
				).toEqual(
					expect.objectContaining({
						run: expect.objectContaining({
							id: runId,
							status: "stalled",
							revision: secondClaimRevision + 1,
						}),
						state: { status: "stalled", reason: "aged_out" },
					})
				);
			}));

		test("counts maxAgeMs from when a suspended run is queued again, not from its earlier attempt", () =>
			withHarness(async (deps) => {
				const { context, repos, publisher } = deps;
				const sleepDurationMs = 2 * ONE_MINUTE_MS;
				const { runId, wakeupAt } = await withFakeClock(EPOCH_MS, () =>
					seedSleepingRun(
						{ daemonContext: context, namespaceRequestContext, publisher, repos },
						{ durationMs: sleepDurationMs }
					)
				);

				// Sleep elapses at wakeupAt and queues the run with a fresh outbox row.
				await withFakeClock(wakeupAt, () =>
					processImminentSleepElapsedRuns(
						context,
						{ repos, publisher },
						{
							pageSize: 100,
							lookaheadWindowMs: 0,
							overshootMs: 0,
							republishBackoff: defaultServerRuntimeConfig.daemons.publishPendingOutboxEntries.republishBackoff,
							chunk: { size: 100, maxConcurrency: 10 },
						}
					)
				);
				await withFakeClock(wakeupAt, () => claimRun({ context: namespaceRequestContext, repos, runId }));

				// Within maxAgeMs of resuming (though long past the initial queue time), recovery releases rather than stalls.
				await withFakeClock(wakeupAt + ONE_MINUTE_MS - 1, () =>
					recoverOverdueOutboxEntries(
						context,
						{ repos },
						{
							claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
							maxAgeMs: ONE_MINUTE_MS,
							pageSize: 100,
							chunk: { size: 100, maxConcurrency: 10 },
						}
					)
				);

				expect(
					await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
				).toEqual(expect.objectContaining({ run: expect.objectContaining({ id: runId, status: "queued" }) }));
			}));

		test("drains every aged-out stale claimed row when they outnumber the page size", () =>
			withHarness(async (deps) => {
				const { context, repos, publisher } = deps;
				const seedDeps = { daemonContext: context, namespaceRequestContext, publisher, repos };
				const runs = await withFakeClock(EPOCH_MS, async () => [
					await seedClaimedRun(seedDeps),
					await seedClaimedRun(seedDeps),
					await seedClaimedRun(seedDeps),
				]);

				await recoverOverdueOutboxEntries(
					context,
					{ repos },
					{
						claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
						maxAgeMs: ONE_MINUTE_MS,
						pageSize: 2,
						chunk: { size: 100, maxConcurrency: 10 },
					}
				);

				for (const { runId } of runs) {
					expect(
						await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
					).toEqual(expect.objectContaining({ run: expect.objectContaining({ id: runId, status: "stalled" }) }));
				}
			}));

		test.skipIf(!allowsConcurrentWriteTransactions())(
			"waits for a cancel that has locked the run, and leaves the run cancelled",
			() =>
				withHarness(async (deps) =>
					withRepos(async (secondaryRepos) => {
						const { context, repos } = deps;
						const { runId } = await withFakeClock(EPOCH_MS, () =>
							seedClaimedRun({
								daemonContext: deps.context,
								namespaceRequestContext,
								publisher: deps.publisher,
								repos: deps.repos,
							})
						);

						const cancelReadRun = createBinaryLatch();
						const commitCancel = createBinaryLatch();
						const cancellationPromise = repos.transaction(async (txRepos) => {
							const pausingTxRepos: TxRepositories = {
								...txRepos,
								workflowRun: {
									...txRepos.workflowRun,
									getByIdWithState: async (filter, options) => {
										const runWithState = await txRepos.workflowRun.getByIdWithState(filter, options);
										cancelReadRun.signal();
										await commitCancel.wait();
										return runWithState;
									},
								},
							};
							return createWorkflowRunStateMachine({
								repos,
								configProvider: handlerConfigProvider,
							}).transitionState(
								namespaceRequestContext,
								{ type: "pessimistic", id: runId, state: { status: "cancelled" } },
								pausingTxRepos
							);
						});
						await cancelReadRun.wait();

						const recoveryPromise = recoverOverdueOutboxEntries(
							context,
							{ repos: secondaryRepos },
							{
								claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS,
								maxAgeMs: ONE_MINUTE_MS,
								pageSize: 100,
								chunk: { size: 100, maxConcurrency: 10 },
							}
						);
						// Gives the recovery time to reach the database while the cancel still holds the run.
						expect(await settleWithin(recoveryPromise, 100)).toBe(false);

						commitCancel.signal();
						await cancellationPromise;
						await recoveryPromise;

						expect(
							await repos.workflowRunOutbox.getByWorkflowRunId({
								namespaceId: namespaceRequestContext.namespaceId,
								workflowRunId: runId,
							})
						).toBeNull();
						expect(
							await repos.workflowRun.getByIdWithState({ namespaceId: namespaceRequestContext.namespaceId, id: runId })
						).toEqual(
							expect.objectContaining({
								run: expect.objectContaining({ id: runId, status: "cancelled" }),
								state: { status: "cancelled" },
							})
						);
					})
				)
		);
	});
});
