import { createBinaryLatch, settleWithin } from "@aikirun/lib/async";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import { describe, expect, test } from "vitest";

import { recoverOverdueOutboxEntries } from "./recover-overdue-outbox-entries";
import type { Repositories, TxRepositories } from "../infra/db/types";
import { createWorkflowRunStateMachine } from "../service/state-machine/workflow-run";
import { createWorkflowRunOutboxService } from "../service/workflow-run-outbox";
import { withFakeClock } from "../testing/clock";
import { namespaceRequestContextFactory } from "../testing/data-factory/middleware/context";
import { createDaemonHarness, withRepos } from "../testing/harness";
import { allowsConcurrentWriteTransactions } from "../testing/infra/db/transaction";
import { seedClaimedRun, seedPublishedRun } from "../testing/seed/run";

const withHarness = createDaemonHarness();

const namespaceRequestContext = namespaceRequestContextFactory.build();

// -1 makes every claimed row stale by arithmetic (claimedAt < now + 1 always holds), so tests
// never depend on real time elapsing between the claim and the daemon run.
const EVERY_CLAIM_IS_STALE_MS = -1;
const ONE_HOUR_MS = 1 * 60 * 60 * 1000;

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
					{ claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS, pageSize: 100, chunk: { size: 100, maxConcurrency: 10 } }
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
					{ claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS, pageSize: 100, chunk: { size: 100, maxConcurrency: 10 } }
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
					{ claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS, pageSize: 100, chunk: { size: 100, maxConcurrency: 10 } }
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
					{ claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS, pageSize: 100, chunk: { size: 100, maxConcurrency: 10 } }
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
					{ claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS, pageSize: 100, chunk: { size: 100, maxConcurrency: 10 } }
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
					{ claimIdleTimeoutMs: ONE_HOUR_MS, pageSize: 100, chunk: { size: 100, maxConcurrency: 10 } }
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
					{ claimIdleTimeoutMs: ONE_HOUR_MS, pageSize: 100, chunk: { size: 100, maxConcurrency: 10 } }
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
					{ claimIdleTimeoutMs: ONE_HOUR_MS, pageSize: 100, chunk: { size: 100, maxConcurrency: 10 } }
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
							return createWorkflowRunStateMachine({ repos }).transitionState(
								namespaceRequestContext,
								{ type: "pessimistic", id: runId, state: { status: "cancelled" } },
								pausingTxRepos
							);
						});
						await cancelReadRun.wait();

						const recoveryPromise = recoverOverdueOutboxEntries(
							context,
							{ repos: secondaryRepos },
							{ claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS, pageSize: 100, chunk: { size: 100, maxConcurrency: 10 } }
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
					{ claimIdleTimeoutMs: EVERY_CLAIM_IS_STALE_MS, pageSize: 100, chunk: { size: 100, maxConcurrency: 10 } }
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
});
