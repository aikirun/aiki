import { createBinaryLatch, settleWithin } from "@aikirun/lib/async";
import { asNonEmptyArray, type NonEmptyArray } from "@aikirun/lib/collection/array";
import { hashInput } from "@aikirun/lib/crypto";
import type { DistributiveOmit } from "@aikirun/lib/object";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { FakePublisher } from "@aikirun/testing/infra/queue";
import { asOpaquePayload } from "@aikirun/testing/payload";
import type { Database } from "@aikirun/types/infra/db";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { WorkflowSource } from "@aikirun/types/workflow";
import type {
	TerminalWorkflowRunStatus,
	TimedWorkflowRunStatus,
	WaitingForSignalWorkflowRunStatus,
	WorkflowRunId,
	WorkflowRunStatus,
} from "@aikirun/types/workflow/run";
import { ulid } from "ulidx";
import { describe, expect, test } from "vitest";

import type { NamespaceRequestContext } from "../../../middleware/context";
import { createWorkflowRunAttributeService } from "../../../service/workflow-run-attribute-service";
import { createWorkflowRunService } from "../../../service/workflow-run-service";
import { END_OF_TIME, withFakeClock } from "../../../testing/clock";
import { referencedWorkflowRunRowFactory } from "../../../testing/data-factory/infra/workflow-run";
import { daemonContextFactory, namespaceRequestContextFactory } from "../../../testing/data-factory/middleware/context";
import { createServiceHarness, withRepos } from "../../../testing/harness";
import { analyzeTable } from "../../../testing/infra/db/analyze";
import {
	allowsConcurrentWriteTransactions,
	writeDuringOrderedTransaction,
} from "../../../testing/infra/db/transaction";
import {
	clearSleepingStateDuration,
	NO_DUE_TIMES,
	readWorkflowRunDueTimes,
	readWorkflowRunStartedAwaitingFixAt,
} from "../../../testing/infra/db/workflow-run";
import { seedActiveAttribute } from "../../../testing/seed/attribute";
import {
	type SeedRunDeps,
	seedAwaitingChildRun,
	seedAwaitingEventRun,
	seedAwaitingFixRun,
	seedAwaitingRetryRun,
	seedCancelledRun,
	seedClaimedRecheckRun,
	seedClaimedRun,
	seedCompletedRun,
	seedFailedRun,
	seedPausedRun,
	seedQueuedRecheckRun,
	seedQueuedRun,
	seedScheduledRun,
	seedSleepingRun,
	seedStalledRun,
} from "../../../testing/seed/run";
import { seedActiveSchedule, seedRunFromSchedule } from "../../../testing/seed/schedule";
import { seedAwaitingTaskRetryRun } from "../../../testing/seed/task";
import type { Repositories, TxRepositories } from "../types";
import type { DueWorkflowRun, WorkflowRunUpdatesWithoutSignalWait } from "../types/workflow-run";

const withHarness = createServiceHarness();

// Seeds a claimed run with its ulid minted at the frozen `mintedAtMs` — later instants mint
// larger ids, pinning the id order the cursor walk depends on — then suspends it on a child wait
// due at `timeoutAt`.
async function suspendRunOnChildWait(
	deps: { context: NamespaceRequestContext; repos: Repositories; publisher: FakePublisher },
	params: { mintedAtMs: TimestampMs; timeoutAt: TimestampMs }
): Promise<string> {
	const { context, repos, publisher } = deps;
	const { runId, revisionWhenClaimed } = await withFakeClock(params.mintedAtMs, () =>
		seedClaimedRun({ namespaceRequestContext: context, repos, publisher })
	);

	await repos.workflowRun.update({
		waitForSignal: true,
		filter: {
			namespaceId: context.namespaceId,
			id: runId as WorkflowRunId,
			revision: revisionWhenClaimed,
			signalSequence: 0,
		},
		updates: {
			latestStateTransitionId: ulid(),
			onSignalSequenceMatch: { status: "awaiting_child_workflow", timeoutAt: params.timeoutAt },
			onSignalSequenceMismatch: { status: "scheduled", scheduledAt: Date.now() as TimestampMs },
		},
	});

	return runId;
}

function orderById<T extends { id: string }>(a: T, b: T): number {
	return a.id < b.id ? -1 : 1;
}

async function getRunRow(repos: Repositories, namespaceId: NamespaceId, runId: string) {
	const row = await repos.workflowRun.getById({ namespaceId, id: runId });
	if (!row) {
		throw new Error(`Run not found: ${runId}`);
	}
	return row;
}

async function getWorkflowId(
	repos: Repositories,
	namespaceId: NamespaceId,
	workflow: { name: string; versionId: string; source: WorkflowSource }
) {
	const row = await repos.workflow.getByNameAndVersion(namespaceId, workflow);
	if (!row) {
		throw new Error(`Workflow not found: ${workflow.source}:${workflow.name}:${workflow.versionId}`);
	}
	return row.id;
}

// Returns the ids of a batch of runs, lowest first. The runs are created from the lowest id to the
// highest, so a write that locks them in table order reaches the highest id last.
async function seedRunBatchInIdOrder(
	db: Database,
	seedRun: () => Promise<{ runId: string }>
): Promise<NonEmptyArray<WorkflowRunId>> {
	const runCount = 120;
	const batchSize = 40;
	const runIds: WorkflowRunId[] = [];
	for (let index = 0; index < runCount; index++) {
		const { runId } = await withFakeClock(1_000_000 + index, seedRun);
		runIds.push(runId as WorkflowRunId);
	}
	await analyzeTable(db, "workflow_run");
	return asNonEmptyArray(runIds.slice(-batchSize));
}

function lockRunsInDescendingIdOrder(runIds: NonEmptyArray<WorkflowRunId>) {
	const daemonContext = daemonContextFactory.build();
	return {
		takeFirstRow: (txRepos: TxRepositories) =>
			txRepos.workflowRun.bulkLock(daemonContext, asNonEmptyArray(runIds.slice(-1))),
		takeOtherRows: (txRepos: TxRepositories) =>
			txRepos.workflowRun.bulkLock(daemonContext, asNonEmptyArray(runIds.slice(0, -1))),
	};
}

type RunSeed = (deps: SeedRunDeps & { publisher: FakePublisher }) => Promise<{ runId: string }>;

/** One run per status, each reached through the paths production takes. */
const seedRunByStatus: Record<WorkflowRunStatus, RunSeed> = {
	scheduled: (deps) => seedScheduledRun(deps),
	queued: (deps) => seedQueuedRun(deps),
	running: (deps) => seedClaimedRun(deps),
	paused: (deps) => seedPausedRun(deps),
	sleeping: (deps) => seedSleepingRun(deps, { durationMs: 60_000 }),
	awaiting_event: (deps) => seedAwaitingEventRun(deps, { eventName: "orderShipped" }),
	awaiting_retry: (deps) => seedAwaitingRetryRun(deps, { nextAttemptAt: 4_000_000 }),
	awaiting_task_retry: (deps) => seedAwaitingTaskRetryRun(deps, { nextAttemptAt: 4_000_000 }),
	awaiting_child_workflow: (deps) => seedAwaitingChildRun(deps),
	awaiting_fix: (deps) => seedAwaitingFixRun(deps, { startedAwaitingFixAt: 4_000_000 }),
	stalled: (deps) => seedStalledRun(deps),
	cancelled: (deps) => seedCancelledRun(deps),
	completed: (deps) => seedCompletedRun(deps),
	failed: (deps) => seedFailedRun(deps),
};

const startedAwaitingFixAt = 3_000_000 as TimestampMs;

function runSeedsForStatusesOtherThan(...excludedStatuses: NonEmptyArray<WorkflowRunStatus>) {
	return Object.entries(seedRunByStatus).filter(
		([seededStatus]) => !excludedStatuses.includes(seededStatus as WorkflowRunStatus)
	);
}

describe("getByIdWithState", () => {
	test("returns a completed state carrying the output key", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId } = await seedCompletedRun(
				{
					namespaceRequestContext: context,
					repos,
					publisher,
				},
				{ output: undefined }
			);

			const row = await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: runId });

			expect(row?.state).toHaveProperty("output");
			expect(row?.state).toEqual({ status: "completed", output: undefined, definitionOutputCodecApplied: false });
		}));

	test("fills in the duration of a sleeping state saved without one", () =>
		withHarness(async ({ context, db, repos, publisher }) => {
			const { runId, wakeupAt } = await seedSleepingRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ durationMs: 90_000 }
			);
			// The seed mints the sleeping transition under a frozen clock, so its id's time is the clock read wakeupAt came from.
			await clearSleepingStateDuration(db, runId);

			const row = await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: runId });

			expect(row?.state).toEqual({ status: "sleeping", durationMs: 90_000, wakeupAt });
		}));

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"with a lock, returns the run's new state after waiting for another transaction to change it",
		() =>
			withHarness(async ({ context, repos: primaryRepos, publisher }) =>
				withRepos(async (secondaryRepos) => {
					const { runId, revisionWhenClaimed, attemptsWhenClaimed } = await seedClaimedRun({
						namespaceRequestContext: context,
						repos: primaryRepos,
						publisher,
					});

					const runPaused = createBinaryLatch();
					const commitPrimaryTx = createBinaryLatch();

					const primaryPromise = primaryRepos.transaction(async (txRepos) => {
						const pausedTransitionId = ulid();
						await txRepos.workflowRun.update({
							waitForSignal: false,
							filter: { namespaceId: context.namespaceId, id: runId },
							updates: { status: "paused", latestStateTransitionId: pausedTransitionId },
						});
						await txRepos.workflowRunOrTaskStateTransition.append({
							id: pausedTransitionId,
							workflowRunId: runId,
							type: "workflow_run",
							attempt: attemptsWhenClaimed,
							revision: revisionWhenClaimed + 1,
							state: { status: "paused" },
						});
						runPaused.signal();
						await commitPrimaryTx.wait();
					});
					await runPaused.wait();

					const lockingReadPromise = secondaryRepos.transaction((txRepos) =>
						txRepos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: runId }, { lock: "update" })
					);
					// Gives the locking read time to reach the database while the pause is still open.
					expect(await settleWithin(lockingReadPromise, 100)).toBe(false);

					commitPrimaryTx.signal();
					await primaryPromise;
					expect(await lockingReadPromise).toEqual({
						run: expect.objectContaining({ id: runId, status: "paused", revision: revisionWhenClaimed + 1 }),
						state: { status: "paused" },
					});
				})
			)
	);
});

describe("getByIdWithWorkflowAndState", () => {
	test("returns the run's workflow and a completed state carrying the output key", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, workflowName, workflowVersionId, workflowSource } = await seedCompletedRun(
				{
					namespaceRequestContext: context,
					repos,
					publisher,
				},
				{ output: undefined }
			);

			const row = await repos.workflowRun.getByIdWithWorkflowAndState({ namespaceId: context.namespaceId, id: runId });

			expect(row?.workflow).toEqual({ name: workflowName, versionId: workflowVersionId, source: workflowSource });
			expect(row?.state).toHaveProperty("output");
			expect(row?.state).toEqual({ status: "completed", output: undefined, definitionOutputCodecApplied: false });
		}));

	test("fills in the duration of a sleeping state saved without one", () =>
		withHarness(async ({ context, db, repos, publisher }) => {
			const { runId, wakeupAt } = await seedSleepingRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ durationMs: 90_000 }
			);
			// The seed mints the sleeping transition under a frozen clock, so its id's time is the clock read wakeupAt came from.
			await clearSleepingStateDuration(db, runId);

			const row = await repos.workflowRun.getByIdWithWorkflowAndState({ namespaceId: context.namespaceId, id: runId });

			expect(row?.state).toEqual({ status: "sleeping", durationMs: 90_000, wakeupAt });
		}));

	test("finds the run only under its own workflow name and version", () =>
		withHarness(async ({ context, repos }) => {
			const { runId, workflowName, workflowVersionId } = await seedScheduledRun({
				namespaceRequestContext: context,
				repos,
			});
			const getRunUnderWorkflow = (workflow: { name: string; versionId: string }) =>
				repos.workflowRun.getByIdWithWorkflowAndState({ namespaceId: context.namespaceId, id: runId, workflow });

			expect(await getRunUnderWorkflow({ name: workflowName, versionId: workflowVersionId })).toEqual(
				expect.objectContaining({ run: expect.objectContaining({ id: runId }) })
			);
			expect(await getRunUnderWorkflow({ name: workflowName, versionId: "v9" })).toBeNull();
			expect(await getRunUnderWorkflow({ name: "bill-orders", versionId: workflowVersionId })).toBeNull();
		}));
});

describe("getByReferenceWithWorkflowAndState", () => {
	test("returns a completed state carrying the output key", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const referenceId = "order-7-ref";
			const { workflowName, workflowVersionId, workflowSource } = await seedCompletedRun(
				{
					namespaceRequestContext: context,
					repos,
					publisher,
				},
				{ output: undefined, options: { reference: { id: referenceId } } }
			);

			const row = await repos.workflowRun.getByReferenceWithWorkflowAndState({
				namespaceId: context.namespaceId,
				name: workflowName,
				versionId: workflowVersionId,
				source: workflowSource,
				referenceId,
			});

			expect(row?.state).toHaveProperty("output");
			expect(row?.state).toEqual({ status: "completed", output: undefined, definitionOutputCodecApplied: false });
		}));

	test("fills in the duration of a sleeping state saved without one", () =>
		withHarness(async ({ context, db, repos, publisher }) => {
			const referenceId = "order-7-ref";
			const { runId, wakeupAt, workflowName, workflowVersionId, workflowSource } = await seedSleepingRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ durationMs: 90_000 },
				{ options: { reference: { id: referenceId } } }
			);
			// The seed mints the sleeping transition under a frozen clock, so its id's time is the clock read wakeupAt came from.
			await clearSleepingStateDuration(db, runId);

			const row = await repos.workflowRun.getByReferenceWithWorkflowAndState({
				namespaceId: context.namespaceId,
				name: workflowName,
				versionId: workflowVersionId,
				source: workflowSource,
				referenceId,
			});

			expect(row?.state).toEqual({ status: "sleeping", durationMs: 90_000, wakeupAt });
		}));

	test("matches the reference under the requested workflow version only", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const referenceId = "order-7-ref";
			const runUnderV2 = await seedClaimedRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ options: { reference: { id: referenceId } } }
			);
			const workflowRunService = createWorkflowRunService({ repos });
			const input = { orderId: "order-7" };
			const underV3RunId = await workflowRunService.createWorkflowRun(context, {
				name: runUnderV2.workflowName,
				versionId: "v3",
				input: asOpaquePayload(input),
				inputHash: { value: hashInput(input) },
				clientHasherApplied: false,
				clientCodecApplied: false,
				definitionInputCodecApplied: false,
				options: { reference: { id: referenceId } },
			});
			const getReferencedRunUnderVersion = (versionId: string) =>
				repos.workflowRun.getByReferenceWithWorkflowAndState({
					namespaceId: context.namespaceId,
					name: runUnderV2.workflowName,
					versionId,
					source: runUnderV2.workflowSource,
					referenceId,
				});

			expect(await getReferencedRunUnderVersion(runUnderV2.workflowVersionId)).toEqual(
				expect.objectContaining({ run: expect.objectContaining({ id: runUnderV2.runId, referenceId }) })
			);
			expect(await getReferencedRunUnderVersion("v3")).toEqual(
				expect.objectContaining({ run: expect.objectContaining({ id: underV3RunId, referenceId }) })
			);
			expect(await getReferencedRunUnderVersion("v9")).toBeNull();
		}));
});

describe("exists", () => {
	test("finds a run in its namespace, and not from another namespace or for an unknown id", () =>
		withHarness(async ({ context, repos }) => {
			const { runId } = await seedScheduledRun({ repos, namespaceRequestContext: context });
			const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;
			const absentRunId = ulid();

			expect(await repos.workflowRun.exists(context.namespaceId, runId)).toBe(true);
			expect(await repos.workflowRun.exists(otherNamespaceId, runId)).toBe(false);
			expect(await repos.workflowRun.exists(context.namespaceId, absentRunId)).toBe(false);
		}));
});

describe("update", () => {
	describe("guarded on the signal sequence", () => {
		// Each waiting status has its own timed-out scan; the cell is the read that would surface
		// the stored timeout.
		const waitingStatusCases = {
			awaiting_event: {
				status: "awaiting_event",
				listTimedOutRuns: (repos: Repositories, dueBy: TimestampMs) =>
					repos.workflowRun.listEventWaitTimedOutRuns(daemonContextFactory.build(), dueBy, 10),
			},
			awaiting_child_workflow: {
				status: "awaiting_child_workflow",
				listTimedOutRuns: (repos: Repositories, dueBy: TimestampMs) =>
					repos.workflowRun.listChildRunWaitTimedOutRuns(daemonContextFactory.build(), dueBy, 10),
			},
		} satisfies {
			[S in WaitingForSignalWorkflowRunStatus]: {
				status: S;
				listTimedOutRuns: (repos: Repositories, dueBy: TimestampMs) => Promise<DueWorkflowRun[]>;
			};
		};

		for (const { status, listTimedOutRuns } of Object.values(waitingStatusCases)) {
			test(`applies the matched ${status} update when the sequence is unchanged`, () =>
				withHarness(async ({ context, repos, publisher }) => {
					const { runId, revisionWhenClaimed } = await seedClaimedRun({
						namespaceRequestContext: context,
						repos,
						publisher,
					});

					const result = await repos.workflowRun.update({
						waitForSignal: true,
						filter: {
							namespaceId: context.namespaceId,
							id: runId as WorkflowRunId,
							revision: revisionWhenClaimed,
							signalSequence: 0,
						},
						updates: {
							latestStateTransitionId: ulid(),
							onSignalSequenceMatch: { status, timeoutAt: null },
							onSignalSequenceMismatch: { status: "scheduled", scheduledAt: Date.now() as TimestampMs },
						},
					});

					expect(result).toEqual({ revision: revisionWhenClaimed + 1, signalSequence: 0 });
					expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual({
						id: runId,
						revision: revisionWhenClaimed + 1,
						status,
					});
				}));

			test(`the matched ${status} update writes the timeout it was given`, () =>
				withHarness(async ({ context, repos, publisher }) => {
					const { runId, revisionWhenClaimed } = await seedClaimedRun({
						namespaceRequestContext: context,
						repos,
						publisher,
					});
					const timeoutAt = 1_000_000 as TimestampMs;

					await repos.workflowRun.update({
						waitForSignal: true,
						filter: {
							namespaceId: context.namespaceId,
							id: runId as WorkflowRunId,
							revision: revisionWhenClaimed,
							signalSequence: 0,
						},
						updates: {
							latestStateTransitionId: ulid(),
							onSignalSequenceMatch: { status, timeoutAt },
							onSignalSequenceMismatch: { status: "scheduled", scheduledAt: Date.now() as TimestampMs },
						},
					});

					expect(await listTimedOutRuns(repos, timeoutAt)).toEqual([
						expect.objectContaining({ id: runId, dueAt: timeoutAt }),
					]);
					expect(await listTimedOutRuns(repos, (timeoutAt - 1) as TimestampMs)).toEqual([]);
				}));

			test(`the matched ${status} without a timeout stores no due time`, () =>
				withHarness(async ({ context, repos, publisher }) => {
					const { runId, revisionWhenClaimed } = await seedClaimedRun({
						namespaceRequestContext: context,
						repos,
						publisher,
					});

					await repos.workflowRun.update({
						waitForSignal: true,
						filter: {
							namespaceId: context.namespaceId,
							id: runId as WorkflowRunId,
							revision: revisionWhenClaimed,
							signalSequence: 0,
						},
						updates: {
							latestStateTransitionId: ulid(),
							onSignalSequenceMatch: { status, timeoutAt: null },
							onSignalSequenceMismatch: { status: "scheduled", scheduledAt: Date.now() as TimestampMs },
						},
					});

					expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual({
						id: runId,
						revision: revisionWhenClaimed + 1,
						status,
					});
					expect(await listTimedOutRuns(repos, END_OF_TIME)).toEqual([]);
				}));
		}

		test("the mismatched update writes the schedule it was given", () =>
			withHarness(async ({ context, repos, publisher }) => {
				const { runId, revisionWhenClaimed } = await seedClaimedRun({
					namespaceRequestContext: context,
					repos,
					publisher,
				});
				await repos.workflowRun.incrementSignalSequence({
					namespaceId: context.namespaceId,
					id: runId as WorkflowRunId,
				});

				const scheduledAt = 2_000_000 as TimestampMs;

				await repos.workflowRun.update({
					waitForSignal: true,
					filter: {
						namespaceId: context.namespaceId,
						id: runId as WorkflowRunId,
						revision: revisionWhenClaimed,
						signalSequence: 0,
					},
					updates: {
						latestStateTransitionId: ulid(),
						onSignalSequenceMatch: { status: "awaiting_event", timeoutAt: null },
						onSignalSequenceMismatch: { status: "scheduled", scheduledAt },
					},
				});

				const daemonContext = daemonContextFactory.build();

				expect(await repos.workflowRun.listDueScheduleRuns(daemonContext, scheduledAt, 10)).toEqual([
					expect.objectContaining({ id: runId, dueAt: scheduledAt }),
				]);
				expect(
					await repos.workflowRun.listDueScheduleRuns(daemonContext, (scheduledAt - 1) as TimestampMs, 10)
				).toEqual([]);
			}));

		test("applies the mismatched update when the sequence has moved", () =>
			withHarness(async ({ context, repos, publisher }) => {
				const { runId, revisionWhenClaimed } = await seedClaimedRun({
					namespaceRequestContext: context,
					repos,
					publisher,
				});
				await repos.workflowRun.incrementSignalSequence({
					namespaceId: context.namespaceId,
					id: runId as WorkflowRunId,
				});

				const result = await repos.workflowRun.update({
					waitForSignal: true,
					filter: {
						namespaceId: context.namespaceId,
						id: runId as WorkflowRunId,
						revision: revisionWhenClaimed,
						signalSequence: 0,
					},
					updates: {
						latestStateTransitionId: ulid(),
						onSignalSequenceMatch: { status: "awaiting_event", timeoutAt: null },
						onSignalSequenceMismatch: { status: "scheduled", scheduledAt: Date.now() as TimestampMs },
					},
				});

				expect(result).toEqual({ revision: revisionWhenClaimed + 1, signalSequence: 1 });
				expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual({
					id: runId,
					revision: revisionWhenClaimed + 1,
					status: "scheduled",
				});
			}));

		test("writes nothing when the revision has moved", () =>
			withHarness(async ({ context, repos, publisher }) => {
				const { runId, revisionWhenClaimed } = await seedClaimedRun({
					namespaceRequestContext: context,
					repos,
					publisher,
				});

				const result = await repos.workflowRun.update({
					waitForSignal: true,
					filter: {
						namespaceId: context.namespaceId,
						id: runId as WorkflowRunId,
						revision: revisionWhenClaimed - 1,
						signalSequence: 0,
					},
					updates: {
						latestStateTransitionId: ulid(),
						onSignalSequenceMatch: { status: "awaiting_event", timeoutAt: null },
						onSignalSequenceMismatch: { status: "scheduled", scheduledAt: Date.now() as TimestampMs },
					},
				});

				expect(result).toBeNull();
				expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual({
					id: runId,
					revision: revisionWhenClaimed,
					status: "running",
				});
			}));

		test("the matched update keeps only the timeout it was given", () =>
			withHarness(async ({ context, db, repos, publisher }) => {
				const { runId, revisionWhenAsleep, wakeupAt } = await seedSleepingRun(
					{ namespaceRequestContext: context, repos, publisher },
					{ durationMs: 60_000 }
				);
				expect(await readWorkflowRunDueTimes(db, runId)).toEqual({ ...NO_DUE_TIMES, wakeupAt });
				const timeoutAt = 1_000_000 as TimestampMs;

				await repos.workflowRun.update({
					waitForSignal: true,
					filter: {
						namespaceId: context.namespaceId,
						id: runId as WorkflowRunId,
						revision: revisionWhenAsleep,
						signalSequence: 0,
					},
					updates: {
						latestStateTransitionId: ulid(),
						onSignalSequenceMatch: { status: "awaiting_event", timeoutAt },
						onSignalSequenceMismatch: { status: "scheduled", scheduledAt: 2_000_000 as TimestampMs },
					},
				});

				expect(await readWorkflowRunDueTimes(db, runId)).toEqual({ ...NO_DUE_TIMES, timeoutAt });
			}));

		for (const [outcome, expectedSignalSequence] of Object.entries({ matched: 0, mismatched: 1 })) {
			test(`the ${outcome} update clears when the run started awaiting a fix`, () =>
				withHarness(async ({ context, db, repos, publisher }) => {
					const { runId, revisionWhenClaimed } = await seedClaimedRecheckRun(
						{ namespaceRequestContext: context, repos, publisher },
						{ startedAwaitingFixAt }
					);
					expect(await readWorkflowRunStartedAwaitingFixAt(db, runId)).toBe(startedAwaitingFixAt);

					await repos.workflowRun.update({
						waitForSignal: true,
						filter: {
							namespaceId: context.namespaceId,
							id: runId,
							revision: revisionWhenClaimed,
							signalSequence: expectedSignalSequence,
						},
						updates: {
							latestStateTransitionId: ulid(),
							onSignalSequenceMatch: { status: "awaiting_event", timeoutAt: null },
							onSignalSequenceMismatch: { status: "scheduled", scheduledAt: 5_000_000 as TimestampMs },
						},
					});

					expect(await readWorkflowRunStartedAwaitingFixAt(db, runId)).toBeNull();
				}));
		}

		test("the mismatched update keeps only the schedule it was given", () =>
			withHarness(async ({ context, db, repos, publisher }) => {
				const { runId, revisionWhenAsleep, wakeupAt } = await seedSleepingRun(
					{ namespaceRequestContext: context, repos, publisher },
					{ durationMs: 60_000 }
				);
				expect(await readWorkflowRunDueTimes(db, runId)).toEqual({ ...NO_DUE_TIMES, wakeupAt });
				await repos.workflowRun.incrementSignalSequence({
					namespaceId: context.namespaceId,
					id: runId as WorkflowRunId,
				});
				const scheduledAt = 2_000_000 as TimestampMs;

				await repos.workflowRun.update({
					waitForSignal: true,
					filter: {
						namespaceId: context.namespaceId,
						id: runId as WorkflowRunId,
						revision: revisionWhenAsleep,
						signalSequence: 0,
					},
					updates: {
						latestStateTransitionId: ulid(),
						onSignalSequenceMatch: { status: "awaiting_event", timeoutAt: 1_000_000 as TimestampMs },
						onSignalSequenceMismatch: { status: "scheduled", scheduledAt },
					},
				});

				expect(await readWorkflowRunDueTimes(db, runId)).toEqual({ ...NO_DUE_TIMES, scheduledAt });
			}));
	});

	describe("without a signal sequence guard", () => {
		test("writes the schedule for a scheduled update", () =>
			withHarness(async ({ context, repos, publisher }) => {
				const scheduledAt = 2_000_000 as TimestampMs;
				const { runId, revisionWhenSuspended } = await seedAwaitingEventRun(
					{ namespaceRequestContext: context, repos, publisher },
					{ eventName: "orderShipped" }
				);

				const result = await repos.workflowRun.update({
					waitForSignal: false,
					filter: { namespaceId: context.namespaceId, id: runId as WorkflowRunId, revision: revisionWhenSuspended },
					updates: { status: "scheduled", latestStateTransitionId: ulid(), scheduledAt },
				});

				expect(result).toEqual({ revision: revisionWhenSuspended + 1, signalSequence: 0 });

				const daemonContext = daemonContextFactory.build();

				expect(await repos.workflowRun.listDueScheduleRuns(daemonContext, scheduledAt, 10)).toEqual([
					expect.objectContaining({ id: runId, dueAt: scheduledAt }),
				]);
				expect(
					await repos.workflowRun.listDueScheduleRuns(daemonContext, (scheduledAt - 1) as TimestampMs, 10)
				).toEqual([]);
			}));

		test("writes the wakeup for a sleeping update", () =>
			withHarness(async ({ context, repos, publisher }) => {
				const wakeupAt = 3_000_000 as TimestampMs;
				const { runId, revisionWhenClaimed } = await seedClaimedRun({
					namespaceRequestContext: context,
					repos,
					publisher,
				});

				const result = await repos.workflowRun.update({
					waitForSignal: false,
					filter: { namespaceId: context.namespaceId, id: runId as WorkflowRunId, revision: revisionWhenClaimed },
					updates: { status: "sleeping", latestStateTransitionId: ulid(), wakeupAt },
				});

				expect(result).toEqual({ revision: revisionWhenClaimed + 1, signalSequence: 0 });

				const daemonContext = daemonContextFactory.build();

				expect(await repos.workflowRun.listSleepElapsedRuns(daemonContext, wakeupAt, 10)).toEqual([
					expect.objectContaining({ id: runId, dueAt: wakeupAt }),
				]);
				expect(await repos.workflowRun.listSleepElapsedRuns(daemonContext, (wakeupAt - 1) as TimestampMs, 10)).toEqual(
					[]
				);
			}));

		/** The statuses a run can only enter with a due time. The update to `awaiting_fix` requires one in its type. */
		const dueTimeRequiredCaseByStatus = {
			scheduled: { status: "scheduled" },
			sleeping: { status: "sleeping" },
			awaiting_retry: { status: "awaiting_retry" },
			awaiting_task_retry: { status: "awaiting_task_retry" },
		} satisfies {
			[Status in Exclude<TimedWorkflowRunStatus, WaitingForSignalWorkflowRunStatus | "awaiting_fix">]: {
				status: Status;
			};
		};

		for (const { status } of Object.values(dueTimeRequiredCaseByStatus)) {
			test(`rejects an update to ${status} without a due time`, () =>
				withHarness(async ({ context, repos, publisher }) => {
					const { runId, revisionWhenClaimed } = await seedClaimedRun({
						namespaceRequestContext: context,
						repos,
						publisher,
					});

					await expect(
						repos.workflowRun.update({
							waitForSignal: false,
							filter: { namespaceId: context.namespaceId, id: runId as WorkflowRunId, revision: revisionWhenClaimed },
							updates: { status, latestStateTransitionId: ulid() },
						})
					).rejects.toThrow();
					expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual({
						id: runId,
						revision: revisionWhenClaimed,
						status: "running",
					});
				}));
		}

		test("writes the next attempt for an awaiting_retry update", () =>
			withHarness(async ({ context, repos, publisher }) => {
				const nextAttemptAt = 4_000_000 as TimestampMs;
				const { runId, revisionWhenClaimed } = await seedClaimedRun({
					namespaceRequestContext: context,
					repos,
					publisher,
				});

				const result = await repos.workflowRun.update({
					waitForSignal: false,
					filter: { namespaceId: context.namespaceId, id: runId as WorkflowRunId, revision: revisionWhenClaimed },
					updates: { status: "awaiting_retry", latestStateTransitionId: ulid(), nextAttemptAt },
				});

				expect(result).toEqual({ revision: revisionWhenClaimed + 1, signalSequence: 0 });

				const daemonContext = daemonContextFactory.build();

				expect(await repos.workflowRun.listRetryableRuns(daemonContext, nextAttemptAt, 10)).toEqual([
					expect.objectContaining({ id: runId, dueAt: nextAttemptAt }),
				]);
				expect(
					await repos.workflowRun.listRetryableRuns(daemonContext, (nextAttemptAt - 1) as TimestampMs, 10)
				).toEqual([]);
			}));

		test("updates without a revision in the filter", () =>
			withHarness(async ({ context, repos, publisher }) => {
				const { runId, revisionWhenClaimed } = await seedClaimedRun({
					namespaceRequestContext: context,
					repos,
					publisher,
				});

				const result = await repos.workflowRun.update({
					waitForSignal: false,
					filter: { namespaceId: context.namespaceId, id: runId as WorkflowRunId },
					updates: { status: "paused", latestStateTransitionId: ulid() },
				});

				expect(result).toEqual({ revision: revisionWhenClaimed + 1, signalSequence: 0 });
				expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual({
					id: runId,
					revision: revisionWhenClaimed + 1,
					status: "paused",
				});
			}));

		test("keeps only the due time the new status carries", () =>
			withHarness(async ({ context, db, repos, publisher }) => {
				const { runId, revisionWhenAsleep, wakeupAt } = await seedSleepingRun(
					{ namespaceRequestContext: context, repos, publisher },
					{ durationMs: 60_000 }
				);
				expect(await readWorkflowRunDueTimes(db, runId)).toEqual({ ...NO_DUE_TIMES, wakeupAt });
				const nextAttemptAt = 4_000_000 as TimestampMs;

				await repos.workflowRun.update({
					waitForSignal: false,
					filter: { namespaceId: context.namespaceId, id: runId as WorkflowRunId, revision: revisionWhenAsleep },
					updates: { status: "awaiting_retry", latestStateTransitionId: ulid(), nextAttemptAt },
				});

				expect(await readWorkflowRunDueTimes(db, runId)).toEqual({ ...NO_DUE_TIMES, nextAttemptAt });
			}));

		test("writes the next attempt and the start of the wait for an awaiting_fix update", () =>
			withHarness(async ({ context, db, repos, publisher }) => {
				const nextAttemptAt = 4_000_000 as TimestampMs;
				const { runId, revisionWhenClaimed } = await seedClaimedRun({
					namespaceRequestContext: context,
					repos,
					publisher,
				});

				await repos.workflowRun.update({
					waitForSignal: false,
					filter: { namespaceId: context.namespaceId, id: runId, revision: revisionWhenClaimed },
					updates: {
						status: "awaiting_fix",
						latestStateTransitionId: ulid(),
						nextAttemptAt,
						now: startedAwaitingFixAt,
					},
				});

				expect(await readWorkflowRunDueTimes(db, runId)).toEqual({ ...NO_DUE_TIMES, nextAttemptAt });
				expect(await readWorkflowRunStartedAwaitingFixAt(db, runId)).toBe(startedAwaitingFixAt);
			}));

		test("keeps when the run first started awaiting a fix on a repeated awaiting_fix update", () =>
			withHarness(async ({ context, db, repos, publisher }) => {
				const { runId, revisionWhenClaimed } = await seedClaimedRecheckRun(
					{ namespaceRequestContext: context, repos, publisher },
					{ startedAwaitingFixAt }
				);

				await repos.workflowRun.update({
					waitForSignal: false,
					filter: { namespaceId: context.namespaceId, id: runId, revision: revisionWhenClaimed },
					updates: {
						status: "awaiting_fix",
						latestStateTransitionId: ulid(),
						nextAttemptAt: 5_000_000 as TimestampMs,
						now: 4_000_000 as TimestampMs,
					},
				});

				expect(await readWorkflowRunStartedAwaitingFixAt(db, runId)).toBe(startedAwaitingFixAt);
			}));

		const dueAt = 5_000_000 as TimestampMs;

		const updateCaseByStatus = {
			scheduled: { updates: { status: "scheduled", scheduledAt: dueAt }, expectedStartedAwaitingFixAt: null },
			queued: { updates: { status: "queued" }, expectedStartedAwaitingFixAt: startedAwaitingFixAt },
			running: { updates: { status: "running" }, expectedStartedAwaitingFixAt: startedAwaitingFixAt },
			paused: { updates: { status: "paused" }, expectedStartedAwaitingFixAt: null },
			sleeping: { updates: { status: "sleeping", wakeupAt: dueAt }, expectedStartedAwaitingFixAt: null },
			awaiting_retry: {
				updates: { status: "awaiting_retry", nextAttemptAt: dueAt },
				expectedStartedAwaitingFixAt: null,
			},
			awaiting_task_retry: {
				updates: { status: "awaiting_task_retry", nextAttemptAt: dueAt },
				expectedStartedAwaitingFixAt: null,
			},
			stalled: { updates: { status: "stalled" }, expectedStartedAwaitingFixAt: null },
			cancelled: { updates: { status: "cancelled" }, expectedStartedAwaitingFixAt: null },
			completed: { updates: { status: "completed" }, expectedStartedAwaitingFixAt: null },
			failed: { updates: { status: "failed" }, expectedStartedAwaitingFixAt: null },
		} satisfies {
			[Status in Exclude<WorkflowRunUpdatesWithoutSignalWait["status"], "awaiting_fix">]: {
				updates: { status: Status } & DistributiveOmit<
					Exclude<WorkflowRunUpdatesWithoutSignalWait, { status: "awaiting_fix" }>,
					"latestStateTransitionId"
				>;
				expectedStartedAwaitingFixAt: TimestampMs | null;
			};
		};

		for (const [status, { updates, expectedStartedAwaitingFixAt }] of Object.entries(updateCaseByStatus)) {
			const outcome = expectedStartedAwaitingFixAt === null ? "clears" : "keeps";

			test(`${outcome} when the run started awaiting a fix on an update to ${status}`, () =>
				withHarness(async ({ context, db, repos, publisher }) => {
					const { runId, revisionWhenClaimed } = await seedClaimedRecheckRun(
						{ namespaceRequestContext: context, repos, publisher },
						{ startedAwaitingFixAt }
					);
					expect(await readWorkflowRunStartedAwaitingFixAt(db, runId)).toBe(startedAwaitingFixAt);

					await repos.workflowRun.update({
						waitForSignal: false,
						filter: { namespaceId: context.namespaceId, id: runId, revision: revisionWhenClaimed },
						updates: { ...updates, latestStateTransitionId: ulid() },
					});

					expect(await readWorkflowRunStartedAwaitingFixAt(db, runId)).toBe(expectedStartedAwaitingFixAt);
				}));
		}

		test("clears every due time when the new status carries none", () =>
			withHarness(async ({ context, db, repos, publisher }) => {
				const { runId, revisionWhenAsleep, wakeupAt } = await seedSleepingRun(
					{ namespaceRequestContext: context, repos, publisher },
					{ durationMs: 60_000 }
				);
				expect(await readWorkflowRunDueTimes(db, runId)).toEqual({ ...NO_DUE_TIMES, wakeupAt });

				await repos.workflowRun.update({
					waitForSignal: false,
					filter: { namespaceId: context.namespaceId, id: runId as WorkflowRunId, revision: revisionWhenAsleep },
					updates: { status: "paused", latestStateTransitionId: ulid() },
				});

				expect(await readWorkflowRunDueTimes(db, runId)).toEqual(NO_DUE_TIMES);
			}));

		const terminalCaseByStatus = {
			cancelled: { status: "cancelled" },
			completed: { status: "completed" },
			failed: { status: "failed" },
		} satisfies { [Status in TerminalWorkflowRunStatus]: { status: Status } };

		for (const { status } of Object.values(terminalCaseByStatus)) {
			test(`a run updated to ${status} is found by its attribute and that status, and a running one is not`, () =>
				withHarness(async ({ context, repos, publisher }) => {
					const { namespaceId } = context;
					const deps = { namespaceRequestContext: context, repos, publisher };
					const { id: definitionId, columnNumber } = await seedActiveAttribute(deps, {
						name: "customer",
						type: "string",
					});
					const endedRun = await seedClaimedRun(deps);
					const runningRun = await seedClaimedRun(deps);
					const attribute = { name: "customer", value: "abc" };
					const workflowRunAttributeService = createWorkflowRunAttributeService({ repos });
					await workflowRunAttributeService.setAttributes(context, { id: endedRun.runId, attributes: [attribute] });
					await workflowRunAttributeService.setAttributes(context, { id: runningRun.runId, attributes: [attribute] });

					await repos.workflowRun.update({
						waitForSignal: false,
						filter: { namespaceId, id: endedRun.runId as WorkflowRunId, revision: endedRun.revisionWhenClaimed },
						updates: { status, latestStateTransitionId: ulid() },
					});

					expect(
						await repos.workflowRun.listByAttribute(
							{ namespaceId, attribute: { ...attribute, definitionId, type: "string", columnNumber }, status },
							{ limit: 10 },
							{ order: "asc" }
						)
					).toEqual([expect.objectContaining({ id: endedRun.runId, status })]);
				}));
		}
	});
});

describe("incrementSignalSequence", () => {
	test("increments the sequence on each call and returns the run with its current state", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed } = await seedClaimedRun({
				namespaceRequestContext: context,
				repos,
				publisher,
			});

			const filter = { namespaceId: context.namespaceId, id: runId as WorkflowRunId };

			expect(await repos.workflowRun.incrementSignalSequence(filter)).toEqual({
				run: { status: "running", revision: revisionWhenClaimed, signalSequence: 1 },
				state: { status: "running" },
			});
			expect(await repos.workflowRun.incrementSignalSequence(filter)).toEqual({
				run: { status: "running", revision: revisionWhenClaimed, signalSequence: 2 },
				state: { status: "running" },
			});
		}));

	test("fills in the duration of a sleeping state saved without one", () =>
		withHarness(async ({ context, db, repos, publisher }) => {
			const { runId, wakeupAt, revisionWhenAsleep } = await seedSleepingRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ durationMs: 90_000 }
			);
			// The seed mints the sleeping transition under a frozen clock, so its id's time is the clock read wakeupAt came from.
			await clearSleepingStateDuration(db, runId);

			expect(
				await repos.workflowRun.incrementSignalSequence({
					namespaceId: context.namespaceId,
					id: runId as WorkflowRunId,
				})
			).toEqual({
				run: { status: "sleeping", revision: revisionWhenAsleep, signalSequence: 1 },
				state: { status: "sleeping", durationMs: 90_000, wakeupAt },
			});
		}));

	test("returns the state recorded by the run's latest transition", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenSuspended } = await seedAwaitingEventRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ eventName: "orderShipped" }
			);

			expect(
				await repos.workflowRun.incrementSignalSequence({
					namespaceId: context.namespaceId,
					id: runId as WorkflowRunId,
				})
			).toEqual({
				run: { status: "awaiting_event", revision: revisionWhenSuspended, signalSequence: 1 },
				state: { status: "awaiting_event", eventName: "orderShipped" },
			});
		}));

	test("returns null for an unknown run", () =>
		withHarness(async ({ context, repos }) => {
			const absentRunId = ulid();

			expect(
				await repos.workflowRun.incrementSignalSequence({
					namespaceId: context.namespaceId,
					id: absentRunId as WorkflowRunId,
				})
			).toBeNull();
		}));
});

describe("bulkIncrementSignalSequence", () => {
	test("bumps the sequence of each listed run and returns each run's options", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const prioritized = await seedClaimedRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ options: { priority: 2 } }
			);
			const plain = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });

			const rows = await repos.workflowRun.bulkIncrementSignalSequence([
				{ namespaceId: context.namespaceId, id: prioritized.runId as WorkflowRunId },
				{ namespaceId: context.namespaceId, id: plain.runId as WorkflowRunId },
			]);

			rows.sort((a, b) => (a.id < b.id ? -1 : 1));
			expect(rows).toEqual([
				expect.objectContaining({
					id: prioritized.runId,
					status: "running",
					revision: prioritized.revisionWhenClaimed,
					signalSequence: 1,
					options: { priority: 2 },
				}),
				expect.objectContaining({
					id: plain.runId,
					status: "running",
					revision: plain.revisionWhenClaimed,
					signalSequence: 1,
					options: null,
				}),
			]);
		}));

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"counts its own increment on top of one that another transaction is making from the highest id down, without a deadlock",
		() =>
			withHarness(async ({ context, db, repos: primaryRepos }) =>
				withRepos(async (secondaryRepos) => {
					const { namespaceId } = context;
					const runIds = await seedRunBatchInIdOrder(db, () =>
						seedScheduledRun({ namespaceRequestContext: context, repos: primaryRepos })
					);
					const toRun = (id: WorkflowRunId) => ({ namespaceId, id });

					const incrementedRuns = await writeDuringOrderedTransaction(
						primaryRepos,
						{
							takeFirstRow: (txRepos) =>
								txRepos.workflowRun.bulkIncrementSignalSequence(asNonEmptyArray(runIds.slice(-1).map(toRun))),
							takeOtherRows: (txRepos) =>
								txRepos.workflowRun.bulkIncrementSignalSequence(asNonEmptyArray(runIds.slice(0, -1).map(toRun))),
						},
						() => secondaryRepos.workflowRun.bulkIncrementSignalSequence(asNonEmptyArray(runIds.map(toRun)))
					);

					expect([...incrementedRuns].sort(orderById)).toEqual(
						runIds.map((id) => expect.objectContaining({ id, signalSequence: 2 }))
					);
				})
			)
	);
});

describe("listDueByIdsAndStatus", () => {
	test("lists the given runs in the status from any namespace and ignores the others", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const otherNamespaceContext = namespaceRequestContextFactory.build();
			const runningRun = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const scheduledRun = await seedScheduledRun({ repos, namespaceRequestContext: context });
			const scheduledRunInOtherNamespace = await seedScheduledRun({
				repos,
				namespaceRequestContext: otherNamespaceContext,
			});
			const absentRunId = ulid();

			const rows = await repos.workflowRun.listDueByIdsAndStatus(daemonContextFactory.build(), {
				ids: [runningRun.runId, scheduledRun.runId, scheduledRunInOtherNamespace.runId, absentRunId],
				status: "scheduled",
				dueBy: END_OF_TIME,
			});

			expect([...rows].sort(orderById)).toEqual(
				[
					{
						id: scheduledRun.runId,
						namespaceId: context.namespaceId,
						revision: scheduledRun.revisionWhenScheduled,
						attempts: scheduledRun.attemptsWhenScheduled,
					},
					{
						id: scheduledRunInOtherNamespace.runId,
						namespaceId: otherNamespaceContext.namespaceId,
						revision: scheduledRunInOtherNamespace.revisionWhenScheduled,
						attempts: scheduledRunInOtherNamespace.attemptsWhenScheduled,
					},
				]
					.sort(orderById)
					.map((run) => expect.objectContaining(run))
			);
		}));

	test("returns when a run started awaiting a fix", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, nextAttemptAt } = await seedAwaitingFixRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ startedAwaitingFixAt }
			);

			expect(
				await repos.workflowRun.listDueByIdsAndStatus(daemonContextFactory.build(), {
					ids: [runId],
					status: "awaiting_fix",
					dueBy: nextAttemptAt,
				})
			).toEqual([expect.objectContaining({ id: runId, startedAwaitingFixAt })]);
		}));

	describe("due time", () => {
		const suspendedAt = 1_000 as TimestampMs;
		const dueAt = 4_000_000 as TimestampMs;

		/** One run per status that waits on a due time, each seeded so that its due time is `dueAt`. */
		const dueRunCaseByStatus = {
			scheduled: {
				status: "scheduled",
				seedRun: (deps) => withFakeClock(dueAt, () => seedScheduledRun(deps)),
			},
			sleeping: {
				status: "sleeping",
				seedRun: (deps) => withFakeClock(suspendedAt, () => seedSleepingRun(deps, { durationMs: dueAt - suspendedAt })),
			},
			awaiting_retry: {
				status: "awaiting_retry",
				seedRun: (deps) => seedAwaitingRetryRun(deps, { nextAttemptAt: dueAt }),
			},
			awaiting_task_retry: {
				status: "awaiting_task_retry",
				seedRun: (deps) => seedAwaitingTaskRetryRun(deps, { nextAttemptAt: dueAt }),
			},
			awaiting_event: {
				status: "awaiting_event",
				seedRun: (deps) =>
					withFakeClock(suspendedAt, () =>
						seedAwaitingEventRun(deps, { eventName: "orderShipped", timeoutInMs: dueAt - suspendedAt })
					),
			},
			awaiting_child_workflow: {
				status: "awaiting_child_workflow",
				seedRun: (deps) =>
					withFakeClock(suspendedAt, () => seedAwaitingChildRun(deps, { timeoutInMs: dueAt - suspendedAt })),
			},
			awaiting_fix: {
				status: "awaiting_fix",
				// The first recheck is due the default base delay after the run started awaiting a fix.
				seedRun: (deps) => seedAwaitingFixRun(deps, { startedAwaitingFixAt: dueAt - 60_000 }),
			},
		} satisfies { [Status in TimedWorkflowRunStatus]: { status: Status; seedRun: RunSeed } };

		for (const { status, seedRun } of Object.values(dueRunCaseByStatus)) {
			test(`lists a run in ${status} due at the cutoff and leaves it out a millisecond earlier`, () =>
				withHarness(async ({ context, repos, publisher }) => {
					const { runId } = await seedRun({ namespaceRequestContext: context, repos, publisher });
					const daemonContext = daemonContextFactory.build();

					expect(
						await repos.workflowRun.listDueByIdsAndStatus(daemonContext, { ids: [runId], status, dueBy: dueAt })
					).toEqual([expect.objectContaining({ id: runId })]);
					expect(
						await repos.workflowRun.listDueByIdsAndStatus(daemonContext, {
							ids: [runId],
							status,
							dueBy: (dueAt - 1) as TimestampMs,
						})
					).toEqual([]);
				}));
		}

		/** The two waits that can have no deadline at all. */
		const waitWithoutDeadlineCaseByStatus = {
			awaiting_event: {
				status: "awaiting_event",
				seedRun: (deps) => seedAwaitingEventRun(deps, { eventName: "orderShipped" }),
			},
			awaiting_child_workflow: {
				status: "awaiting_child_workflow",
				seedRun: (deps) => seedAwaitingChildRun(deps),
			},
		} satisfies { [Status in WaitingForSignalWorkflowRunStatus]: { status: Status; seedRun: RunSeed } };

		for (const { status, seedRun } of Object.values(waitWithoutDeadlineCaseByStatus)) {
			test(`never lists a run in ${status} without a deadline`, () =>
				withHarness(async ({ context, repos, publisher }) => {
					const { runId } = await seedRun({ namespaceRequestContext: context, repos, publisher });

					expect(
						await repos.workflowRun.listDueByIdsAndStatus(daemonContextFactory.build(), {
							ids: [runId],
							status,
							dueBy: END_OF_TIME,
						})
					).toEqual([]);
				}));
		}
	});
});

describe("listFixableRuns", () => {
	test("lists a run due at the cutoff and leaves it out a millisecond earlier", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const seedDeps = { namespaceRequestContext: context, repos, publisher };
			const { runId, nextAttemptAt, revisionWhenSuspended, attemptsWhenClaimed } = await seedAwaitingFixRun(seedDeps, {
				startedAwaitingFixAt,
			});
			const daemonContext = daemonContextFactory.build();

			expect(await repos.workflowRun.listFixableRuns(daemonContext, nextAttemptAt, 10)).toEqual([
				expect.objectContaining({
					id: runId,
					namespaceId: context.namespaceId,
					revision: revisionWhenSuspended,
					attempts: attemptsWhenClaimed,
					dueAt: nextAttemptAt,
					startedAwaitingFixAt,
				}),
			]);
			expect(await repos.workflowRun.listFixableRuns(daemonContext, (nextAttemptAt - 1) as TimestampMs, 10)).toEqual(
				[]
			);
		}));

	test("leaves out runs whose next attempt is a retry or a task retry", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const seedDeps = { namespaceRequestContext: context, repos, publisher };
			const nextAttemptAt = 4_000_000 as TimestampMs;
			await seedAwaitingRetryRun(seedDeps, { nextAttemptAt });
			await seedAwaitingTaskRetryRun(seedDeps, { nextAttemptAt });

			expect(await repos.workflowRun.listFixableRuns(daemonContextFactory.build(), nextAttemptAt, 10)).toEqual([]);
		}));
});

describe("getChildRuns", () => {
	test("lists the parent's children with their options", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parentRun = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const pooledChildRun = await seedScheduledRun(
				{ repos, namespaceRequestContext: context },
				{
					parent: { workflowRunId: parentRun.runId, expectedRevision: parentRun.revisionWhenClaimed, sequence: 1 },
					options: { pool: "warehouse-eu" },
				}
			);
			const plainChildRun = await seedScheduledRun(
				{ repos, namespaceRequestContext: context },
				{ parent: { workflowRunId: parentRun.runId, expectedRevision: parentRun.revisionWhenClaimed, sequence: 2 } }
			);
			await seedScheduledRun({ repos, namespaceRequestContext: context });

			const rows = await repos.workflowRun.getChildRuns({ namespaceId: context.namespaceId, id: parentRun.runId });

			expect([...rows].sort(orderById)).toEqual(
				[
					{ id: pooledChildRun.runId, options: { pool: "warehouse-eu" } },
					{ id: plainChildRun.runId, options: null },
				].sort(orderById)
			);
		}));

	test("narrows to children in the given statuses", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parentRun = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const runningChildRun = await seedClaimedRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ parent: { workflowRunId: parentRun.runId, expectedRevision: parentRun.revisionWhenClaimed, sequence: 1 } }
			);
			await seedScheduledRun(
				{ repos, namespaceRequestContext: context },
				{ parent: { workflowRunId: parentRun.runId, expectedRevision: parentRun.revisionWhenClaimed, sequence: 2 } }
			);

			const rows = await repos.workflowRun.getChildRuns({
				namespaceId: context.namespaceId,
				id: parentRun.runId,
				childRunStatus: ["running"],
			});

			expect(rows).toEqual([{ id: runningChildRun.runId, options: null }]);
		}));
});

describe("getChildRunsWithWorkflow", () => {
	test("lists the parent's children with their workflow, input hash, reference, creation time and the parent's revision and sequence", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parentRun = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const childRun = await seedScheduledRun(
				{ repos, namespaceRequestContext: context },
				{
					parent: { workflowRunId: parentRun.runId, expectedRevision: parentRun.revisionWhenClaimed, sequence: 3 },
					options: { reference: { id: "order-7-child" } },
				}
			);
			const childRunCreatedAt = (
				await repos.workflowRun.getByIdWithWorkflowAndState({ namespaceId: context.namespaceId, id: childRun.runId })
			)?.run.createdAt;
			expect(childRunCreatedAt).toBeGreaterThan(0);

			expect(
				await repos.workflowRun.getChildRunsWithWorkflow({ namespaceId: context.namespaceId, id: parentRun.runId })
			).toEqual([
				{
					run: {
						id: childRun.runId,
						inputHash: childRun.inputHash,
						referenceId: "order-7-child",
						createdAt: childRunCreatedAt,
						parentWorkflowRunRevision: parentRun.revisionWhenClaimed,
						parentWorkflowRunSequence: 3,
					},
					workflow: { name: parentRun.workflowName, versionId: parentRun.workflowVersionId },
				},
			]);
		}));
});

describe("getLatestChildRunSequence", () => {
	test("returns the highest sequence among the children started at the revision", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parentRun = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			for (const sequence of [2, 5]) {
				await seedScheduledRun(
					{ repos, namespaceRequestContext: context },
					{ parent: { workflowRunId: parentRun.runId, expectedRevision: parentRun.revisionWhenClaimed, sequence } }
				);
			}

			expect(
				await repos.workflowRun.getLatestChildRunSequence({
					namespaceId: context.namespaceId,
					id: parentRun.runId,
					revision: parentRun.revisionWhenClaimed,
				})
			).toBe(5);
		}));

	test("leaves out the children of other runs", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parentRun = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const otherParentRun = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			// Both parents are at the same revision, so only the parent filter keeps the other run's child out.
			expect(otherParentRun.revisionWhenClaimed).toBe(parentRun.revisionWhenClaimed);
			await seedScheduledRun(
				{ repos, namespaceRequestContext: context },
				{ parent: { workflowRunId: parentRun.runId, expectedRevision: parentRun.revisionWhenClaimed, sequence: 2 } }
			);
			await seedScheduledRun(
				{ repos, namespaceRequestContext: context },
				{
					parent: {
						workflowRunId: otherParentRun.runId,
						expectedRevision: otherParentRun.revisionWhenClaimed,
						sequence: 5,
					},
				}
			);

			expect(
				await repos.workflowRun.getLatestChildRunSequence({
					namespaceId: context.namespaceId,
					id: parentRun.runId,
					revision: parentRun.revisionWhenClaimed,
				})
			).toBe(2);
		}));

	test("returns null at a revision no child was started at, even when an earlier revision has some", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenSuspended } = await seedAwaitingChildRun({
				namespaceRequestContext: context,
				repos,
				publisher,
			});

			expect(
				await repos.workflowRun.getLatestChildRunSequence({
					namespaceId: context.namespaceId,
					id: runId,
					revision: revisionWhenSuspended,
				})
			).toBeNull();
		}));
});

describe("hasChildRuns", () => {
	test("reports which of the given runs have children", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parentRun = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			await seedScheduledRun(
				{ repos, namespaceRequestContext: context },
				{ parent: { workflowRunId: parentRun.runId, expectedRevision: parentRun.revisionWhenClaimed, sequence: 1 } }
			);
			const childlessRun = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });

			expect(await repos.workflowRun.hasChildRuns([{ id: parentRun.runId }, { id: childlessRun.runId }])).toEqual(
				new Set([parentRun.runId])
			);
		}));

	test("counts only children in the given statuses", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const parentRun = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			await seedScheduledRun(
				{ repos, namespaceRequestContext: context },
				{ parent: { workflowRunId: parentRun.runId, expectedRevision: parentRun.revisionWhenClaimed, sequence: 1 } }
			);

			expect(await repos.workflowRun.hasChildRuns([{ id: parentRun.runId }], ["running"])).toEqual(new Set());
			expect(await repos.workflowRun.hasChildRuns([{ id: parentRun.runId }], ["scheduled"])).toEqual(
				new Set([parentRun.runId])
			);
		}));
});

describe("insertIfMissing", () => {
	test("adds a run whose reference id is not used under its workflow and returns true", () =>
		withHarness(async ({ context, repos }) => {
			const { workflowName, workflowVersionId, workflowSource } = await seedScheduledRun(
				{ namespaceRequestContext: context, repos },
				{ options: { reference: { id: "order-7-ref" } } }
			);
			const workflowId = await getWorkflowId(repos, context.namespaceId, {
				name: workflowName,
				versionId: workflowVersionId,
				source: workflowSource,
			});
			const secondRun = referencedWorkflowRunRowFactory.build({
				namespaceId: context.namespaceId,
				workflowId,
				referenceId: "order-8-ref",
			});

			expect(await repos.workflowRun.insertIfMissing(secondRun)).toBe(true);
			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: secondRun.id })).toEqual({
				id: secondRun.id,
				revision: 0,
				status: "scheduled",
			});
		}));

	test("returns false and adds nothing for a second run with the same workflow and reference id", () =>
		withHarness(async ({ context, repos }) => {
			const referenceId = "order-7-ref";
			const { workflowName, workflowVersionId, workflowSource } = await seedScheduledRun(
				{ namespaceRequestContext: context, repos },
				{ options: { reference: { id: referenceId } } }
			);
			const workflowId = await getWorkflowId(repos, context.namespaceId, {
				name: workflowName,
				versionId: workflowVersionId,
				source: workflowSource,
			});
			const secondRun = referencedWorkflowRunRowFactory.build({
				namespaceId: context.namespaceId,
				workflowId,
				referenceId,
			});

			expect(await repos.workflowRun.insertIfMissing(secondRun)).toBe(false);
			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: secondRun.id })).toBeNull();
		}));

	test("returns false when another transaction commits the same workflow and reference id first", () =>
		withHarness(async ({ context, repos: primaryRepos }) =>
			withRepos(async (secondaryRepos) => {
				const { workflowName, workflowVersionId, workflowSource } = await seedScheduledRun({
					namespaceRequestContext: context,
					repos: primaryRepos,
				});
				const workflowId = await getWorkflowId(primaryRepos, context.namespaceId, {
					name: workflowName,
					versionId: workflowVersionId,
					source: workflowSource,
				});
				const referenceId = "order-8-ref";
				const primaryRun = referencedWorkflowRunRowFactory.build({
					namespaceId: context.namespaceId,
					workflowId,
					referenceId,
				});
				const secondaryRun = referencedWorkflowRunRowFactory.build({
					namespaceId: context.namespaceId,
					workflowId,
					referenceId,
				});

				const primaryRunInserted = createBinaryLatch();
				const commitPrimaryTx = createBinaryLatch();

				// Transaction A inserts the run, then stays open (uncommitted) until released.
				const primaryPromise = primaryRepos.transaction(async (txRepos) => {
					const runInserted = await txRepos.workflowRun.insertIfMissing(primaryRun);
					primaryRunInserted.signal();
					await commitPrimaryTx.wait();
					return runInserted;
				});
				await primaryRunInserted.wait();

				// Connection B inserts a run with the same workflow and reference id while A is still open.
				const secondaryPromise = secondaryRepos.workflowRun.insertIfMissing(secondaryRun);
				// B cannot answer while A is open: A may still roll back.
				expect(await settleWithin(secondaryPromise, 100)).toBe(false);

				commitPrimaryTx.signal();
				expect(await primaryPromise).toBe(true);
				expect(await secondaryPromise).toBe(false);
			})
		));
});

describe("getByWorkflowAndReferenceId", () => {
	test("finds the run by workflow and reference in its namespace only", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const referenceId = "order-7-ref";
			const { runId, workflowName, workflowVersionId, workflowSource } = await seedClaimedRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ options: { reference: { id: referenceId } } }
			);
			const workflowId = await getWorkflowId(repos, context.namespaceId, {
				name: workflowName,
				versionId: workflowVersionId,
				source: workflowSource,
			});
			const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;
			const absentWorkflowId = ulid();

			expect(
				await repos.workflowRun.getByWorkflowAndReferenceId({
					namespaceId: context.namespaceId,
					workflowId,
					referenceId,
				})
			).toEqual(expect.objectContaining({ id: runId }));
			expect(
				await repos.workflowRun.getByWorkflowAndReferenceId({
					namespaceId: context.namespaceId,
					workflowId,
					referenceId: "order-8-ref",
				})
			).toBeNull();
			expect(
				await repos.workflowRun.getByWorkflowAndReferenceId({
					namespaceId: context.namespaceId,
					workflowId: absentWorkflowId,
					referenceId,
				})
			).toBeNull();
			expect(
				await repos.workflowRun.getByWorkflowAndReferenceId({ namespaceId: otherNamespaceId, workflowId, referenceId })
			).toBeNull();
		}));
});

describe("listByWorkflowAndReferenceIdPairs", () => {
	test("lists the runs matching any of the pairs", () =>
		withHarness(async ({ context, repos }) => {
			const seedReferencedRun = (referenceId: string) =>
				seedScheduledRun({ repos, namespaceRequestContext: context }, { options: { reference: { id: referenceId } } });
			const order7Run = await seedReferencedRun("order-7-ref");
			const order8Run = await seedReferencedRun("order-8-ref");
			await seedReferencedRun("order-9-ref");
			const workflowId = await getWorkflowId(repos, context.namespaceId, {
				name: "ship-orders",
				versionId: "v2",
				source: "user",
			});

			const rows = await repos.workflowRun.listByWorkflowAndReferenceIdPairs({
				pairs: [
					{ namespaceId: context.namespaceId, workflowId, referenceId: "order-7-ref" },
					{ namespaceId: context.namespaceId, workflowId, referenceId: "order-8-ref" },
				],
			});

			expect([...rows].sort(orderById)).toEqual(
				[
					{ id: order7Run.runId, workflowId, referenceId: "order-7-ref", attempts: 1, options: {} },
					{ id: order8Run.runId, workflowId, referenceId: "order-8-ref", attempts: 1, options: {} },
				].sort(orderById)
			);
		}));

	test("narrows to the given statuses", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const runningRun = await seedClaimedRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ options: { reference: { id: "order-7-ref" } } }
			);
			await seedScheduledRun(
				{ repos, namespaceRequestContext: context },
				{ options: { reference: { id: "order-8-ref" } } }
			);
			const workflowId = await getWorkflowId(repos, context.namespaceId, {
				name: runningRun.workflowName,
				versionId: runningRun.workflowVersionId,
				source: runningRun.workflowSource,
			});

			const rows = await repos.workflowRun.listByWorkflowAndReferenceIdPairs({
				pairs: [
					{ namespaceId: context.namespaceId, workflowId, referenceId: "order-7-ref" },
					{ namespaceId: context.namespaceId, workflowId, referenceId: "order-8-ref" },
				],
				status: ["running"],
			});

			expect(rows).toEqual([expect.objectContaining({ id: runningRun.runId, referenceId: "order-7-ref" })]);
		}));
});

describe("listByFilters", () => {
	test("lists the namespace's runs by id in the requested order, with their workflow", () =>
		withHarness(async ({ context, repos }) => {
			const base = Date.now();
			const olderRun = await withFakeClock(base, () => seedScheduledRun({ repos, namespaceRequestContext: context }));
			const newerRun = await withFakeClock(base + 1, () =>
				seedScheduledRun({ repos, namespaceRequestContext: context })
			);
			await seedScheduledRun({ repos, namespaceRequestContext: namespaceRequestContextFactory.build() });
			const expectedRow = (runId: string) =>
				expect.objectContaining({
					id: runId,
					status: "scheduled",
					referenceId: null,
					name: "ship-orders",
					versionId: "v2",
				});

			expect(
				await repos.workflowRun.listByFilters({ namespaceId: context.namespaceId }, { limit: 10 }, { order: "asc" })
			).toEqual([expectedRow(olderRun.runId), expectedRow(newerRun.runId)]);
			expect(
				await repos.workflowRun.listByFilters({ namespaceId: context.namespaceId }, { limit: 10 }, { order: "desc" })
			).toEqual([expectedRow(newerRun.runId), expectedRow(olderRun.runId)]);
		}));

	test("starts after the cursor in the requested order and stops at the limit", () =>
		withHarness(async ({ context, repos }) => {
			const base = Date.now();
			const oldestRun = await withFakeClock(base, () => seedScheduledRun({ repos, namespaceRequestContext: context }));
			const middleRun = await withFakeClock(base + 1, () =>
				seedScheduledRun({ repos, namespaceRequestContext: context })
			);
			const newestRun = await withFakeClock(base + 2, () =>
				seedScheduledRun({ repos, namespaceRequestContext: context })
			);

			expect(
				await repos.workflowRun.listByFilters(
					{ namespaceId: context.namespaceId },
					{ limit: 1, cursor: { id: oldestRun.runId } },
					{ order: "asc" }
				)
			).toEqual([expect.objectContaining({ id: middleRun.runId })]);
			expect(
				await repos.workflowRun.listByFilters(
					{ namespaceId: context.namespaceId },
					{ limit: 1, cursor: { id: newestRun.runId } },
					{ order: "desc" }
				)
			).toEqual([expect.objectContaining({ id: middleRun.runId })]);
		}));

	test("narrows to the given status", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const runningRun = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			await seedScheduledRun({ repos, namespaceRequestContext: context });

			expect(
				await repos.workflowRun.listByFilters(
					{ namespaceId: context.namespaceId, status: "running" },
					{ limit: 10 },
					{ order: "asc" }
				)
			).toEqual([expect.objectContaining({ id: runningRun.runId, status: "running" })]);
		}));

	test("pages the runs with the given status from the cursor in the requested order", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const deps = { namespaceRequestContext: context, repos, publisher };
			const filter = { namespaceId: context.namespaceId, status: "completed" as const };
			const base = Date.now();
			const oldestRun = await withFakeClock(base, () => seedCompletedRun(deps));
			await withFakeClock(base + 1, () => seedCancelledRun(deps));
			const middleRun = await withFakeClock(base + 2, () => seedCompletedRun(deps));
			await withFakeClock(base + 3, () => seedFailedRun(deps));
			const newestRun = await withFakeClock(base + 4, () => seedCompletedRun(deps));
			const oldestRow = expect.objectContaining({ id: oldestRun.runId });
			const middleRow = expect.objectContaining({ id: middleRun.runId });
			const newestRow = expect.objectContaining({ id: newestRun.runId });

			expect(await repos.workflowRun.listByFilters(filter, { limit: 10 }, { order: "asc" })).toEqual([
				oldestRow,
				middleRow,
				newestRow,
			]);
			expect(
				await repos.workflowRun.listByFilters(filter, { limit: 10, cursor: { id: oldestRun.runId } }, { order: "asc" })
			).toEqual([middleRow, newestRow]);
			expect(
				await repos.workflowRun.listByFilters(filter, { limit: 10, cursor: { id: newestRun.runId } }, { order: "desc" })
			).toEqual([middleRow, oldestRow]);
		}));

	test("narrows to the given workflow", () =>
		withHarness(async ({ context, repos }) => {
			const { namespaceId } = context;
			const { runId } = await seedScheduledRun({ repos, namespaceRequestContext: context });
			const { schedule } = await seedActiveSchedule({ repos, namespaceRequestContext: context });
			await seedRunFromSchedule({ repos, namespaceRequestContext: context }, { schedule });
			const workflowId = await getWorkflowId(repos, namespaceId, {
				name: "ship-orders",
				versionId: "v2",
				source: "user",
			});

			expect(
				await repos.workflowRun.listByFilters({ namespaceId, workflowId }, { limit: 10 }, { order: "asc" })
			).toEqual([expect.objectContaining({ id: runId, name: "ship-orders" })]);
		}));

	test("lists no runs for a schedule or a workflow of another namespace", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ repos, namespaceRequestContext: context });
			await seedRunFromSchedule({ repos, namespaceRequestContext: context }, { schedule });
			const workflowId = await getWorkflowId(repos, context.namespaceId, {
				name: schedule.workflowName,
				versionId: schedule.workflowVersionId,
				source: "user",
			});
			const { namespaceId } = namespaceRequestContextFactory.build();

			for (const filter of [
				{ namespaceId, scheduleId: schedule.id },
				{ namespaceId, workflowId },
			]) {
				expect(await repos.workflowRun.listByFilters(filter, { limit: 10 }, { order: "asc" })).toEqual([]);
			}
		}));

	test("narrows to the runs the given schedule created", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ repos, namespaceRequestContext: context });
			const { runId } = await seedRunFromSchedule({ repos, namespaceRequestContext: context }, { schedule });
			await seedScheduledRun({ repos, namespaceRequestContext: context });

			expect(
				await repos.workflowRun.listByFilters(
					{ namespaceId: context.namespaceId, scheduleId: schedule.id },
					{ limit: 10 },
					{ order: "asc" }
				)
			).toEqual([
				expect.objectContaining({
					id: runId,
					status: "queued",
					name: schedule.workflowName,
					versionId: schedule.workflowVersionId,
				}),
			]);
		}));

	test("narrows a schedule's runs to the given status", () =>
		withHarness(async ({ context, repos }) => {
			const { namespaceId } = context;
			const { schedule } = await seedActiveSchedule({ repos, namespaceRequestContext: context });
			const { runId } = await seedRunFromSchedule({ repos, namespaceRequestContext: context }, { schedule });
			const listByStatus = (status: WorkflowRunStatus) =>
				repos.workflowRun.listByFilters(
					{ namespaceId, scheduleId: schedule.id, status },
					{ limit: 10 },
					{ order: "asc" }
				);

			expect(await listByStatus("queued")).toEqual([expect.objectContaining({ id: runId })]);
			expect(await listByStatus("failed")).toEqual([]);
		}));
});

describe("listByAttribute", () => {
	test("pages the runs that match the attribute from the cursor in the requested order", () =>
		withHarness(async ({ context, repos }) => {
			const { namespaceId } = context;
			const deps = { namespaceRequestContext: context, repos };
			const { id: definitionId, columnNumber } = await seedActiveAttribute(deps, { name: "customer", type: "string" });
			const base = Date.now();
			const firstRun = await withFakeClock(base, () => seedScheduledRun(deps));
			const secondRun = await withFakeClock(base + 1, () => seedScheduledRun(deps));
			// Between two matching runs, so that both pages below would hold it if the attribute were ignored.
			await withFakeClock(base + 2, () => seedScheduledRun(deps));
			const thirdRun = await withFakeClock(base + 3, () => seedScheduledRun(deps));
			const fourthRun = await withFakeClock(base + 4, () => seedScheduledRun(deps));
			for (const { runId } of [firstRun, secondRun, thirdRun, fourthRun]) {
				await repos.workflowRunAttribute.upsert(namespaceId, { workflowRunId: runId, values: { string1: "abc" } });
			}
			const filter: Parameters<Repositories["workflowRun"]["listByAttribute"]>[0] = {
				namespaceId,
				attribute: { definitionId, name: "customer", type: "string", columnNumber, value: "abc" },
			};

			expect(
				await repos.workflowRun.listByAttribute(filter, { limit: 2, cursor: { id: firstRun.runId } }, { order: "asc" })
			).toEqual([
				expect.objectContaining({
					id: secondRun.runId,
					status: "scheduled",
					referenceId: null,
					name: "ship-orders",
					versionId: "v2",
				}),
				expect.objectContaining({ id: thirdRun.runId }),
			]);
			expect(
				await repos.workflowRun.listByAttribute(
					filter,
					{ limit: 2, cursor: { id: fourthRun.runId } },
					{ order: "desc" }
				)
			).toEqual([expect.objectContaining({ id: thirdRun.runId }), expect.objectContaining({ id: secondRun.runId })]);
		}));

	test("finds nothing by an attribute that has been deleted, even once its column belongs to another name", () =>
		withHarness(async ({ context, repos }) => {
			const { namespaceId } = context;
			const deps = { namespaceRequestContext: context, repos };
			const customer = await seedActiveAttribute(deps, { name: "customer", type: "string" });
			const { runId } = await seedScheduledRun(deps);
			await repos.workflowRunAttribute.upsert(namespaceId, { workflowRunId: runId, values: { string1: "abc" } });
			const listByDefinition = (definition: { id: string; name: string; columnNumber: number }) =>
				repos.workflowRun.listByAttribute(
					{
						namespaceId,
						attribute: {
							definitionId: definition.id,
							name: definition.name,
							type: "string",
							columnNumber: definition.columnNumber,
							value: "abc",
						},
					},
					{ limit: 10 },
					{ order: "asc" }
				);
			const runFound = [expect.objectContaining({ id: runId })];
			expect(await listByDefinition(customer)).toEqual(runFound);

			await repos.attributeDefinition.releaseColumnByName(namespaceId, "customer");
			expect(await listByDefinition(customer)).toEqual([]);

			const { id, type, columnNumber } = customer;
			await repos.attributeDefinition.activate(namespaceId, [{ id, type, columnNumber, name: "region" }]);
			expect(await listByDefinition(customer)).toEqual([]);
			expect(await listByDefinition({ ...customer, name: "region" })).toEqual(runFound);
		}));
});

describe("listTaskRetryableRuns", () => {
	test("lists a run suspended on a task retry due at the cutoff and skips one due after it", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const nextAttemptAt = 4_000_000 as TimestampMs;
			const { runId } = await seedAwaitingTaskRetryRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ nextAttemptAt }
			);
			const daemonContext = daemonContextFactory.build();

			expect(await repos.workflowRun.listTaskRetryableRuns(daemonContext, nextAttemptAt, 10)).toEqual([
				expect.objectContaining({ id: runId, dueAt: nextAttemptAt }),
			]);
			expect(
				await repos.workflowRun.listTaskRetryableRuns(daemonContext, (nextAttemptAt - 1) as TimestampMs, 10)
			).toEqual([]);
		}));
});

describe("listChildRunWaitTimedOutRuns", () => {
	test("resumes past the frontier to later deadlines", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const deps = { context, repos, publisher };
			const runA = await suspendRunOnChildWait(deps, {
				mintedAtMs: 1_000 as TimestampMs,
				timeoutAt: 1_000_000 as TimestampMs,
			});
			const runB = await suspendRunOnChildWait(deps, {
				mintedAtMs: 2_000 as TimestampMs,
				timeoutAt: 2_000_000 as TimestampMs,
			});
			const runC = await suspendRunOnChildWait(deps, {
				mintedAtMs: 3_000 as TimestampMs,
				timeoutAt: 3_000_000 as TimestampMs,
			});

			const daemonContext = daemonContextFactory.build();
			const dueBy = 3_000_000 as TimestampMs;

			expect(await repos.workflowRun.listChildRunWaitTimedOutRuns(daemonContext, dueBy, 2)).toEqual([
				expect.objectContaining({ id: runA, dueAt: 1_000_000 }),
				expect.objectContaining({ id: runB, dueAt: 2_000_000 }),
			]);

			expect(
				await repos.workflowRun.listChildRunWaitTimedOutRuns(daemonContext, dueBy, 2, {
					order: 2_000_000,
					id: runB,
					maxSeenId: runB,
				})
			).toEqual([expect.objectContaining({ id: runC, dueAt: 3_000_000 })]);
		}));

	test("splits deadline ties by id across pages", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const deps = { context, repos, publisher };
			const sharedDeadline = 1_000_000 as TimestampMs;
			const runA = await suspendRunOnChildWait(deps, { mintedAtMs: 1_000 as TimestampMs, timeoutAt: sharedDeadline });
			const runB = await suspendRunOnChildWait(deps, { mintedAtMs: 2_000 as TimestampMs, timeoutAt: sharedDeadline });

			const daemonContext = daemonContextFactory.build();

			expect(await repos.workflowRun.listChildRunWaitTimedOutRuns(daemonContext, sharedDeadline, 1)).toEqual([
				expect.objectContaining({ id: runA, dueAt: sharedDeadline }),
			]);

			expect(
				await repos.workflowRun.listChildRunWaitTimedOutRuns(daemonContext, sharedDeadline, 1, {
					order: sharedDeadline,
					id: runA,
					maxSeenId: runA,
				})
			).toEqual([expect.objectContaining({ id: runB, dueAt: sharedDeadline })]);
		}));

	test("returns a run behind the frontier when its id is newer than any seen", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const deps = { context, repos, publisher };
			// Already-walked bystander: due behind the frontier with an id below maxSeenId, so
			// the late-insert clause must not resurrect it.
			await suspendRunOnChildWait(deps, { mintedAtMs: 1_000 as TimestampMs, timeoutAt: 1_000_000 as TimestampMs });
			const runB = await suspendRunOnChildWait(deps, {
				mintedAtMs: 2_000 as TimestampMs,
				timeoutAt: 2_000_000 as TimestampMs,
			});
			// Minted after the walk passed its deadline: due behind the frontier, ulid above
			// maxSeenId — the late insert the third clause exists for.
			const lateRun = await suspendRunOnChildWait(deps, {
				mintedAtMs: 3_000 as TimestampMs,
				timeoutAt: 1_500_000 as TimestampMs,
			});

			const daemonContext = daemonContextFactory.build();

			expect(
				await repos.workflowRun.listChildRunWaitTimedOutRuns(daemonContext, 3_000_000 as TimestampMs, 10, {
					order: 2_000_000,
					id: runB,
					maxSeenId: runB,
				})
			).toEqual([expect.objectContaining({ id: lateRun, dueAt: 1_500_000 })]);
		}));
});

describe("bulkTransitionToQueued", () => {
	test("queues the runs whose expected revision matches, points them at their transition, and returns their ids and revisions", () =>
		withHarness(async ({ context, repos }) => {
			const matchedRun = await seedScheduledRun({ repos, namespaceRequestContext: context });
			const staleRevisionRun = await seedScheduledRun({ repos, namespaceRequestContext: context });
			const staleRowBefore = await getRunRow(repos, context.namespaceId, staleRevisionRun.runId);
			const transitionId = ulid();
			await repos.workflowRunOrTaskStateTransition.append({
				id: transitionId,
				workflowRunId: matchedRun.runId,
				type: "workflow_run",
				attempt: matchedRun.attemptsWhenScheduled,
				revision: matchedRun.revisionWhenScheduled + 1,
				state: { status: "queued", reason: "new" },
			});

			const queuedRuns = await repos.workflowRun.bulkTransitionToQueued(daemonContextFactory.build(), "scheduled", [
				{
					filter: { id: matchedRun.runId, revision: matchedRun.revisionWhenScheduled },
					update: { stateTransitionId: transitionId },
				},
				{
					filter: { id: staleRevisionRun.runId, revision: staleRevisionRun.revisionWhenScheduled - 1 },
					update: { stateTransitionId: ulid() },
				},
			]);

			expect(queuedRuns).toEqual([{ id: matchedRun.runId, revision: matchedRun.revisionWhenScheduled + 1 }]);
			expect(
				await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: matchedRun.runId })
			).toEqual({
				run: expect.objectContaining({
					id: matchedRun.runId,
					status: "queued",
					revision: matchedRun.revisionWhenScheduled + 1,
					attempts: matchedRun.attemptsWhenScheduled,
					latestStateTransitionId: transitionId,
				}),
				state: { status: "queued", reason: "new" },
			});
			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: staleRevisionRun.runId })).toEqual(
				staleRowBefore
			);
		}));

	test("charges an attempt when asked", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const nextAttemptAt = 4_000_000;
			const { runId, revisionWhenSuspended, attemptsWhenClaimed } = await seedAwaitingRetryRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ nextAttemptAt }
			);
			const transitionId = ulid();
			await repos.workflowRunOrTaskStateTransition.append({
				id: transitionId,
				workflowRunId: runId,
				type: "workflow_run",
				attempt: attemptsWhenClaimed + 1,
				revision: revisionWhenSuspended + 1,
				state: { status: "queued", reason: "retry" },
			});

			const queuedRuns = await repos.workflowRun.bulkTransitionToQueued(
				daemonContextFactory.build(),
				"awaiting_retry",
				[{ filter: { id: runId, revision: revisionWhenSuspended }, update: { stateTransitionId: transitionId } }],
				{ incrementAttempts: true }
			);

			expect(queuedRuns).toEqual([{ id: runId, revision: revisionWhenSuspended + 1 }]);
			expect(await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: runId })).toEqual({
				run: expect.objectContaining({
					id: runId,
					status: "queued",
					revision: revisionWhenSuspended + 1,
					attempts: attemptsWhenClaimed + 1,
				}),
				state: { status: "queued", reason: "retry" },
			});
		}));

	test("moves a run from the status it is told to move from", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenAsleep } = await seedSleepingRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ durationMs: 60_000 }
			);

			const queuedRuns = await repos.workflowRun.bulkTransitionToQueued(daemonContextFactory.build(), "sleeping", [
				{ filter: { id: runId, revision: revisionWhenAsleep }, update: { stateTransitionId: ulid() } },
			]);

			expect(queuedRuns).toEqual([{ id: runId, revision: revisionWhenAsleep + 1 }]);
			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual({
				id: runId,
				revision: revisionWhenAsleep + 1,
				status: "queued",
			});
		}));

	test("clears the due time of the runs it queues", () =>
		withHarness(async ({ context, db, repos, publisher }) => {
			const { runId, revisionWhenAsleep, wakeupAt } = await seedSleepingRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ durationMs: 60_000 }
			);
			expect(await readWorkflowRunDueTimes(db, runId)).toEqual({ ...NO_DUE_TIMES, wakeupAt });

			await repos.workflowRun.bulkTransitionToQueued(daemonContextFactory.build(), "sleeping", [
				{ filter: { id: runId, revision: revisionWhenAsleep }, update: { stateTransitionId: ulid() } },
			]);

			expect(await readWorkflowRunDueTimes(db, runId)).toEqual(NO_DUE_TIMES);
		}));

	test("keeps when the runs it queues started awaiting a fix", () =>
		withHarness(async ({ context, db, repos, publisher }) => {
			const { runId, revisionWhenSuspended } = await seedAwaitingFixRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ startedAwaitingFixAt }
			);

			await repos.workflowRun.bulkTransitionToQueued(daemonContextFactory.build(), "awaiting_fix", [
				{ filter: { id: runId, revision: revisionWhenSuspended }, update: { stateTransitionId: ulid() } },
			]);

			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual({
				id: runId,
				revision: revisionWhenSuspended + 1,
				status: "queued",
			});
			expect(await readWorkflowRunStartedAwaitingFixAt(db, runId)).toBe(startedAwaitingFixAt);
		}));

	for (const [status, seedRun] of runSeedsForStatusesOtherThan("scheduled")) {
		test(`leaves a ${status} run alone when moving from scheduled`, () =>
			withHarness(async ({ context, repos, publisher }) => {
				const { runId } = await seedRun({ repos, namespaceRequestContext: context, publisher });
				const rowBefore = await getRunRow(repos, context.namespaceId, runId);
				expect(rowBefore).toEqual(expect.objectContaining({ status }));

				const queuedRuns = await repos.workflowRun.bulkTransitionToQueued(daemonContextFactory.build(), "scheduled", [
					{ filter: { id: runId, revision: rowBefore.revision }, update: { stateTransitionId: ulid() } },
				]);

				expect(queuedRuns).toEqual([]);
				expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual(rowBefore);
			}));
	}

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"queues runs that another transaction is locking from the highest id down, without a deadlock",
		() =>
			withHarness(async ({ context, db, repos: primaryRepos }) =>
				withRepos(async (secondaryRepos) => {
					const runIds = await seedRunBatchInIdOrder(db, () =>
						seedScheduledRun({ namespaceRequestContext: context, repos: primaryRepos })
					);

					const queuedRuns = await writeDuringOrderedTransaction(
						primaryRepos,
						lockRunsInDescendingIdOrder(runIds),
						() =>
							secondaryRepos.workflowRun.bulkTransitionToQueued(
								daemonContextFactory.build(),
								"scheduled",
								asNonEmptyArray(
									runIds.map((id) => ({ filter: { id, revision: 0 }, update: { stateTransitionId: ulid() } }))
								)
							)
					);

					expect([...queuedRuns].sort(orderById)).toEqual(runIds.map((id) => ({ id, revision: 1 })));
				})
			)
	);

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"queues a run while another transaction is adding a row that refers to it",
		() =>
			withHarness(async ({ context, repos: primaryRepos }) =>
				withRepos(async (secondaryRepos) => {
					const { runId } = await seedScheduledRun({ namespaceRequestContext: context, repos: primaryRepos });

					const transitionAppended = createBinaryLatch();
					const commitPrimaryTx = createBinaryLatch();
					const primaryPromise = primaryRepos.transaction(async (txRepos) => {
						await txRepos.workflowRunOrTaskStateTransition.append({
							id: ulid(),
							workflowRunId: runId,
							type: "workflow_run",
							attempt: 1,
							revision: 1,
							state: { status: "paused" },
						});
						transitionAppended.signal();
						await commitPrimaryTx.wait();
					});
					await transitionAppended.wait();

					// Awaited before the primary commits, so a write that waits for the primary never returns.
					const queuedRuns = await secondaryRepos.workflowRun.bulkTransitionToQueued(
						daemonContextFactory.build(),
						"scheduled",
						[{ filter: { id: runId, revision: 0 }, update: { stateTransitionId: ulid() } }]
					);
					commitPrimaryTx.signal();
					await primaryPromise;

					expect(queuedRuns).toEqual([{ id: runId, revision: 1 }]);
				})
			)
	);
});

describe("bulkTransitionToScheduled", () => {
	test("schedules the suspended runs whose expected revision matches at the given time and returns their ids", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const scheduledAt = 2_000_000 as TimestampMs;
			const matchedRun = await seedAwaitingEventRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ eventName: "orderShipped" }
			);
			const staleRevisionRun = await seedAwaitingEventRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ eventName: "orderShipped" }
			);
			const staleRowBefore = await getRunRow(repos, context.namespaceId, staleRevisionRun.runId);
			const transitionId = ulid();
			await repos.workflowRunOrTaskStateTransition.append({
				id: transitionId,
				workflowRunId: matchedRun.runId,
				type: "workflow_run",
				attempt: matchedRun.attemptsWhenClaimed,
				revision: matchedRun.revisionWhenSuspended + 1,
				state: { status: "scheduled", reason: "event", scheduledAt },
			});

			const scheduledIds = await repos.workflowRun.bulkTransitionToScheduled("awaiting_event", scheduledAt, [
				{
					filter: {
						namespaceId: context.namespaceId,
						id: matchedRun.runId,
						revision: matchedRun.revisionWhenSuspended,
					},
					update: { stateTransitionId: transitionId },
				},
				{
					filter: {
						namespaceId: context.namespaceId,
						id: staleRevisionRun.runId,
						revision: staleRevisionRun.revisionWhenSuspended - 1,
					},
					update: { stateTransitionId: ulid() },
				},
			]);

			expect(scheduledIds).toEqual([matchedRun.runId]);
			expect(
				await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: matchedRun.runId })
			).toEqual({
				run: expect.objectContaining({
					id: matchedRun.runId,
					status: "scheduled",
					revision: matchedRun.revisionWhenSuspended + 1,
					latestStateTransitionId: transitionId,
				}),
				state: { status: "scheduled", reason: "event", scheduledAt },
			});
			const daemonContext = daemonContextFactory.build();
			expect(await repos.workflowRun.listDueScheduleRuns(daemonContext, scheduledAt, 10)).toEqual([
				expect.objectContaining({ id: matchedRun.runId, dueAt: scheduledAt }),
			]);
			expect(await repos.workflowRun.listDueScheduleRuns(daemonContext, (scheduledAt - 1) as TimestampMs, 10)).toEqual(
				[]
			);
			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: staleRevisionRun.runId })).toEqual(
				staleRowBefore
			);
		}));

	test("leaves a run alone when the namespace does not match", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenSuspended } = await seedAwaitingEventRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ eventName: "orderShipped" }
			);
			const rowBefore = await getRunRow(repos, context.namespaceId, runId);
			const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;

			const scheduledIds = await repos.workflowRun.bulkTransitionToScheduled(
				"awaiting_event",
				2_000_000 as TimestampMs,
				[
					{
						filter: { namespaceId: otherNamespaceId, id: runId, revision: revisionWhenSuspended },
						update: { stateTransitionId: ulid() },
					},
				]
			);

			expect(scheduledIds).toEqual([]);
			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual(rowBefore);
		}));

	test("moves a run from the status it is told to move from", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenSuspended } = await seedAwaitingChildRun({
				namespaceRequestContext: context,
				repos,
				publisher,
			});

			const scheduledIds = await repos.workflowRun.bulkTransitionToScheduled(
				"awaiting_child_workflow",
				2_000_000 as TimestampMs,
				[
					{
						filter: { namespaceId: context.namespaceId, id: runId, revision: revisionWhenSuspended },
						update: { stateTransitionId: ulid() },
					},
				]
			);

			expect(scheduledIds).toEqual([runId]);
			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual({
				id: runId,
				revision: revisionWhenSuspended + 1,
				status: "scheduled",
			});
		}));

	test("keeps only the schedule it was given", () =>
		withHarness(async ({ context, db, repos, publisher }) => {
			const timeoutAt = 1_000_000 as TimestampMs;
			const runId = await suspendRunOnChildWait(
				{ context, repos, publisher },
				{ mintedAtMs: Date.now() as TimestampMs, timeoutAt }
			);
			const { revision } = await getRunRow(repos, context.namespaceId, runId);
			expect(await readWorkflowRunDueTimes(db, runId)).toEqual({ ...NO_DUE_TIMES, timeoutAt });
			const scheduledAt = 2_000_000 as TimestampMs;

			await repos.workflowRun.bulkTransitionToScheduled("awaiting_child_workflow", scheduledAt, [
				{ filter: { namespaceId: context.namespaceId, id: runId, revision }, update: { stateTransitionId: ulid() } },
			]);

			expect(await readWorkflowRunDueTimes(db, runId)).toEqual({ ...NO_DUE_TIMES, scheduledAt });
		}));

	for (const [status, seedRun] of runSeedsForStatusesOtherThan("awaiting_event")) {
		test(`leaves a ${status} run alone when moving from awaiting_event`, () =>
			withHarness(async ({ context, repos, publisher }) => {
				const { runId } = await seedRun({ repos, namespaceRequestContext: context, publisher });
				const rowBefore = await getRunRow(repos, context.namespaceId, runId);
				expect(rowBefore).toEqual(expect.objectContaining({ status }));

				const scheduledIds = await repos.workflowRun.bulkTransitionToScheduled(
					"awaiting_event",
					2_000_000 as TimestampMs,
					[
						{
							filter: { namespaceId: context.namespaceId, id: runId, revision: rowBefore.revision },
							update: { stateTransitionId: ulid() },
						},
					]
				);

				expect(scheduledIds).toEqual([]);
				expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual(rowBefore);
			}));
	}
});

describe("bulkTransitionToCancelled and bulkTransitionToCancelledInNamespace", () => {
	test("bulkTransitionToCancelledInNamespace cancels the namespace's runs and returns each run's revision, attempts, options and parent", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const pooledRun = await seedClaimedRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ options: { pool: "warehouse-eu" } }
			);
			const suspendedParentRun = await seedAwaitingChildRun({ namespaceRequestContext: context, repos, publisher });

			const cancelledRows = await repos.workflowRun.bulkTransitionToCancelledInNamespace(context.namespaceId, [
				pooledRun.runId,
				suspendedParentRun.child.runId,
			]);

			expect([...cancelledRows].sort(orderById)).toEqual(
				[
					{
						id: pooledRun.runId,
						revision: pooledRun.revisionWhenClaimed + 1,
						attempts: pooledRun.attemptsWhenClaimed,
						options: { pool: "warehouse-eu" },
						parentWorkflowRunId: null,
					},
					{
						id: suspendedParentRun.child.runId,
						revision: suspendedParentRun.child.revisionWhenClaimed + 1,
						attempts: suspendedParentRun.child.attemptsWhenClaimed,
						options: null,
						parentWorkflowRunId: suspendedParentRun.runId,
					},
				].sort(orderById)
			);
			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: pooledRun.runId })).toEqual({
				id: pooledRun.runId,
				revision: pooledRun.revisionWhenClaimed + 1,
				status: "cancelled",
			});
			expect(
				await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: suspendedParentRun.child.runId })
			).toEqual({
				id: suspendedParentRun.child.runId,
				revision: suspendedParentRun.child.revisionWhenClaimed + 1,
				status: "cancelled",
			});
		}));

	test("bulkTransitionToCancelledInNamespace leaves a run in another namespace alone", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId } = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const rowBefore = await getRunRow(repos, context.namespaceId, runId);
			const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;

			expect(await repos.workflowRun.bulkTransitionToCancelledInNamespace(otherNamespaceId, [runId])).toEqual([]);
			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual(rowBefore);
		}));

	test("bulkTransitionToCancelled cancels runs from any namespace and returns each run's namespace and revision", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const otherNamespaceContext = namespaceRequestContextFactory.build();
			const runInOwnNamespace = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const runInOtherNamespace = await seedClaimedRun({
				namespaceRequestContext: otherNamespaceContext,
				repos,
				publisher,
			});

			const cancelledRows = await repos.workflowRun.bulkTransitionToCancelled(daemonContextFactory.build(), [
				runInOwnNamespace.runId,
				runInOtherNamespace.runId,
			]);

			expect([...cancelledRows].sort(orderById)).toEqual(
				[
					{
						id: runInOwnNamespace.runId,
						namespaceId: context.namespaceId,
						revision: runInOwnNamespace.revisionWhenClaimed + 1,
						attempts: runInOwnNamespace.attemptsWhenClaimed,
						options: null,
						parentWorkflowRunId: null,
					},
					{
						id: runInOtherNamespace.runId,
						namespaceId: otherNamespaceContext.namespaceId,
						revision: runInOtherNamespace.revisionWhenClaimed + 1,
						attempts: runInOtherNamespace.attemptsWhenClaimed,
						options: null,
						parentWorkflowRunId: null,
					},
				].sort(orderById)
			);
			expect(
				await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runInOwnNamespace.runId })
			).toEqual({
				id: runInOwnNamespace.runId,
				revision: runInOwnNamespace.revisionWhenClaimed + 1,
				status: "cancelled",
			});
			expect(
				await repos.workflowRun.getById({
					namespaceId: otherNamespaceContext.namespaceId,
					id: runInOtherNamespace.runId,
				})
			).toEqual({
				id: runInOtherNamespace.runId,
				revision: runInOtherNamespace.revisionWhenClaimed + 1,
				status: "cancelled",
			});
		}));

	const terminalSeedByStatus = {
		cancelled: seedRunByStatus.cancelled,
		completed: seedRunByStatus.completed,
		failed: seedRunByStatus.failed,
	} satisfies Record<TerminalWorkflowRunStatus, RunSeed>;

	const cancelVariants = {
		bulkTransitionToCancelledInNamespace: (
			repos: Repositories,
			context: NamespaceRequestContext,
			runIds: NonEmptyArray<string>
		) => repos.workflowRun.bulkTransitionToCancelledInNamespace(context.namespaceId, runIds),
		bulkTransitionToCancelled: (
			repos: Repositories,
			_context: NamespaceRequestContext,
			runIds: NonEmptyArray<string>
		) => repos.workflowRun.bulkTransitionToCancelled(daemonContextFactory.build(), runIds),
	};

	for (const [variant, cancel] of Object.entries(cancelVariants)) {
		test(`${variant} clears the due time of the runs it cancels`, () =>
			withHarness(async ({ context, db, repos, publisher }) => {
				const { runId, wakeupAt } = await seedSleepingRun(
					{ namespaceRequestContext: context, repos, publisher },
					{ durationMs: 60_000 }
				);
				expect(await readWorkflowRunDueTimes(db, runId)).toEqual({ ...NO_DUE_TIMES, wakeupAt });

				await cancel(repos, context, [runId]);

				expect(await readWorkflowRunDueTimes(db, runId)).toEqual(NO_DUE_TIMES);
			}));

		test(`${variant} clears when the runs it cancels started awaiting a fix`, () =>
			withHarness(async ({ context, db, repos, publisher }) => {
				const { runId } = await seedAwaitingFixRun(
					{ namespaceRequestContext: context, repos, publisher },
					{ startedAwaitingFixAt }
				);
				expect(await readWorkflowRunStartedAwaitingFixAt(db, runId)).toBe(startedAwaitingFixAt);

				expect(await cancel(repos, context, [runId])).toEqual([expect.objectContaining({ id: runId })]);

				expect(await readWorkflowRunStartedAwaitingFixAt(db, runId)).toBeNull();
			}));

		test(`a run cancelled by ${variant} is found by its attribute and that status, and a running one is not`, () =>
			withHarness(async ({ context, repos, publisher }) => {
				const { namespaceId } = context;
				const deps = { namespaceRequestContext: context, repos, publisher };
				const { id: definitionId, columnNumber } = await seedActiveAttribute(deps, {
					name: "customer",
					type: "string",
				});
				const endedRun = await seedClaimedRun(deps);
				const runningRun = await seedClaimedRun(deps);
				const attribute = { name: "customer", value: "abc" };
				const workflowRunAttributeService = createWorkflowRunAttributeService({ repos });
				await workflowRunAttributeService.setAttributes(context, { id: endedRun.runId, attributes: [attribute] });
				await workflowRunAttributeService.setAttributes(context, { id: runningRun.runId, attributes: [attribute] });

				await cancel(repos, context, [endedRun.runId]);

				expect(
					await repos.workflowRun.listByAttribute(
						{
							namespaceId,
							attribute: { ...attribute, definitionId, type: "string", columnNumber },
							status: "cancelled",
						},
						{ limit: 10 },
						{ order: "asc" }
					)
				).toEqual([expect.objectContaining({ id: endedRun.runId, status: "cancelled" })]);
			}));

		test.skipIf(!allowsConcurrentWriteTransactions())(
			`${variant} cancels runs that another transaction is locking from the highest id down, without a deadlock`,
			() =>
				withHarness(async ({ context, db, repos: primaryRepos }) =>
					withRepos(async (secondaryRepos) => {
						const runIds = await seedRunBatchInIdOrder(db, () =>
							seedScheduledRun({ namespaceRequestContext: context, repos: primaryRepos })
						);

						const cancelledRuns = await writeDuringOrderedTransaction(
							primaryRepos,
							lockRunsInDescendingIdOrder(runIds),
							() => cancel(secondaryRepos, context, runIds)
						);

						expect(cancelledRuns.map((run) => ({ id: run.id, revision: run.revision })).sort(orderById)).toEqual(
							runIds.map((id) => ({ id, revision: 1 }))
						);
					})
				)
		);

		for (const [status, seedRun] of Object.entries(terminalSeedByStatus)) {
			test(`${variant} leaves a ${status} run alone`, () =>
				withHarness(async ({ context, repos, publisher }) => {
					const { runId } = await seedRun({ repos, namespaceRequestContext: context, publisher });
					const rowBefore = await getRunRow(repos, context.namespaceId, runId);
					expect(rowBefore).toEqual(expect.objectContaining({ status }));

					expect(await cancel(repos, context, [runId])).toEqual([]);
					expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual(rowBefore);
				}));
		}
	}
});

describe("bulkTransitionToStalled", () => {
	test("stalls queued runs and returns each run's namespace, revision and attempts", () =>
		withHarness(async ({ context, db, repos }) => {
			const { runId, revisionWhenQueued, attemptsWhenQueued } = await seedQueuedRun({
				repos,
				namespaceRequestContext: context,
			});

			expect(
				await repos.workflowRun.bulkTransitionToStalled(daemonContextFactory.build(), ["queued"], [runId])
			).toEqual([
				{ id: runId, namespaceId: context.namespaceId, revision: revisionWhenQueued + 1, attempts: attemptsWhenQueued },
			]);
			expect(await readWorkflowRunDueTimes(db, runId)).toEqual(NO_DUE_TIMES);
			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual({
				id: runId,
				revision: revisionWhenQueued + 1,
				status: "stalled",
			});
		}));

	test("stalls both queued and running runs when both source statuses are given", () =>
		withHarness(async ({ context, db, repos, publisher }) => {
			const queuedRun = await seedQueuedRun({ repos, namespaceRequestContext: context });
			const claimedRun = await seedClaimedRun({ repos, namespaceRequestContext: context, publisher });

			const stalledRuns = await repos.workflowRun.bulkTransitionToStalled(
				daemonContextFactory.build(),
				["queued", "running"],
				[queuedRun.runId, claimedRun.runId]
			);

			expect([...stalledRuns].sort(orderById)).toEqual(
				[
					{
						id: queuedRun.runId,
						namespaceId: context.namespaceId,
						revision: queuedRun.revisionWhenQueued + 1,
						attempts: queuedRun.attemptsWhenQueued,
					},
					{
						id: claimedRun.runId,
						namespaceId: context.namespaceId,
						revision: claimedRun.revisionWhenClaimed + 1,
						attempts: claimedRun.attemptsWhenClaimed,
					},
				].sort(orderById)
			);
			expect(await readWorkflowRunDueTimes(db, queuedRun.runId)).toEqual(NO_DUE_TIMES);
			expect(await readWorkflowRunDueTimes(db, claimedRun.runId)).toEqual(NO_DUE_TIMES);
			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: queuedRun.runId })).toEqual({
				id: queuedRun.runId,
				revision: queuedRun.revisionWhenQueued + 1,
				status: "stalled",
			});
			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: claimedRun.runId })).toEqual({
				id: claimedRun.runId,
				revision: claimedRun.revisionWhenClaimed + 1,
				status: "stalled",
			});
		}));

	test("clears when the runs it stalls started awaiting a fix", () =>
		withHarness(async ({ context, db, repos, publisher }) => {
			const { runId } = await seedQueuedRecheckRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ startedAwaitingFixAt }
			);
			expect(await readWorkflowRunStartedAwaitingFixAt(db, runId)).toBe(startedAwaitingFixAt);

			expect(
				await repos.workflowRun.bulkTransitionToStalled(daemonContextFactory.build(), ["queued"], [runId])
			).toEqual([expect.objectContaining({ id: runId })]);

			expect(await readWorkflowRunStartedAwaitingFixAt(db, runId)).toBeNull();
		}));

	for (const [status, seedRun] of runSeedsForStatusesOtherThan("queued")) {
		test(`leaves a ${status} run alone when only queued is given`, () =>
			withHarness(async ({ context, repos, publisher }) => {
				const { runId } = await seedRun({ repos, namespaceRequestContext: context, publisher });
				const rowBefore = await getRunRow(repos, context.namespaceId, runId);
				expect(rowBefore).toEqual(expect.objectContaining({ status }));

				expect(
					await repos.workflowRun.bulkTransitionToStalled(daemonContextFactory.build(), ["queued"], [runId])
				).toEqual([]);
				expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual(rowBefore);
			}));
	}

	for (const [status, seedRun] of runSeedsForStatusesOtherThan("queued", "running")) {
		test(`leaves a ${status} run alone when queued and running are given`, () =>
			withHarness(async ({ context, repos, publisher }) => {
				const { runId } = await seedRun({ repos, namespaceRequestContext: context, publisher });
				const rowBefore = await getRunRow(repos, context.namespaceId, runId);
				expect(rowBefore).toEqual(expect.objectContaining({ status }));

				expect(
					await repos.workflowRun.bulkTransitionToStalled(daemonContextFactory.build(), ["queued", "running"], [runId])
				).toEqual([]);
				expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual(rowBefore);
			}));
	}

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"stalls runs that another transaction is locking from the highest id down, without a deadlock",
		() =>
			withHarness(async ({ context, db, repos: primaryRepos }) =>
				withRepos(async (secondaryRepos) => {
					const runIds = await seedRunBatchInIdOrder(db, () =>
						seedQueuedRun({ namespaceRequestContext: context, repos: primaryRepos })
					);

					const stalledRuns = await writeDuringOrderedTransaction(
						primaryRepos,
						lockRunsInDescendingIdOrder(runIds),
						() => secondaryRepos.workflowRun.bulkTransitionToStalled(daemonContextFactory.build(), ["queued"], runIds)
					);

					expect([...stalledRuns].sort(orderById)).toEqual(
						runIds.map((id) => expect.objectContaining({ id, revision: 2 }))
					);
				})
			)
	);
});

describe("bulkTransitionAwaitingFixToStalled", () => {
	test("stalls runs awaiting a fix and returns each run's namespace, revision and attempts", () =>
		withHarness(async ({ context, db, repos, publisher }) => {
			const { runId, nextAttemptAt, revisionWhenSuspended, attemptsWhenClaimed } = await seedAwaitingFixRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ startedAwaitingFixAt }
			);
			expect(await readWorkflowRunDueTimes(db, runId)).toEqual({ ...NO_DUE_TIMES, nextAttemptAt });
			expect(await readWorkflowRunStartedAwaitingFixAt(db, runId)).toBe(startedAwaitingFixAt);

			expect(
				await repos.workflowRun.bulkTransitionAwaitingFixToStalled(daemonContextFactory.build(), [
					{ id: runId, revision: revisionWhenSuspended },
				])
			).toEqual([
				{
					id: runId,
					namespaceId: context.namespaceId,
					revision: revisionWhenSuspended + 1,
					attempts: attemptsWhenClaimed,
				},
			]);

			expect(await readWorkflowRunDueTimes(db, runId)).toEqual(NO_DUE_TIMES);
			expect(await readWorkflowRunStartedAwaitingFixAt(db, runId)).toBeNull();
			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual({
				id: runId,
				revision: revisionWhenSuspended + 1,
				status: "stalled",
			});
		}));

	test("leaves a run at another revision alone and stalls the others", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const seedDeps = { namespaceRequestContext: context, repos, publisher };
			const staleRevisionRun = await seedAwaitingFixRun(seedDeps, { startedAwaitingFixAt });
			const currentRevisionRun = await seedAwaitingFixRun(seedDeps, { startedAwaitingFixAt });

			expect(
				await repos.workflowRun.bulkTransitionAwaitingFixToStalled(daemonContextFactory.build(), [
					{ id: staleRevisionRun.runId, revision: staleRevisionRun.revisionWhenSuspended - 1 },
					{ id: currentRevisionRun.runId, revision: currentRevisionRun.revisionWhenSuspended },
				])
			).toEqual([expect.objectContaining({ id: currentRevisionRun.runId })]);
			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: staleRevisionRun.runId })).toEqual(
				{
					id: staleRevisionRun.runId,
					revision: staleRevisionRun.revisionWhenSuspended,
					status: "awaiting_fix",
				}
			);
		}));

	for (const [status, seedRun] of runSeedsForStatusesOtherThan("awaiting_fix")) {
		test(`leaves a ${status} run alone`, () =>
			withHarness(async ({ context, repos, publisher }) => {
				const { runId } = await seedRun({ repos, namespaceRequestContext: context, publisher });
				const rowBefore = await getRunRow(repos, context.namespaceId, runId);
				expect(rowBefore).toEqual(expect.objectContaining({ status }));

				expect(
					await repos.workflowRun.bulkTransitionAwaitingFixToStalled(daemonContextFactory.build(), [
						{ id: runId, revision: rowBefore.revision },
					])
				).toEqual([]);
				expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual(rowBefore);
			}));
	}

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"stalls runs that another transaction is locking from the highest id down, without a deadlock",
		() =>
			withHarness(async ({ context, db, repos: primaryRepos, publisher }) =>
				withRepos(async (secondaryRepos) => {
					const runIds = await seedRunBatchInIdOrder(db, () =>
						seedAwaitingFixRun(
							{ namespaceRequestContext: context, repos: primaryRepos, publisher },
							{ startedAwaitingFixAt }
						)
					);
					const runs = await Promise.all(runIds.map((runId) => getRunRow(primaryRepos, context.namespaceId, runId)));

					const stalledRuns = await writeDuringOrderedTransaction(
						primaryRepos,
						lockRunsInDescendingIdOrder(runIds),
						() =>
							secondaryRepos.workflowRun.bulkTransitionAwaitingFixToStalled(
								daemonContextFactory.build(),
								asNonEmptyArray(runs.map(({ id, revision }) => ({ id, revision })))
							)
					);

					expect([...stalledRuns].sort(orderById)).toEqual(
						runs.map(({ id, revision }) => expect.objectContaining({ id, revision: revision + 1 }))
					);
				})
			)
	);
});

describe("bulkLock", () => {
	test.skipIf(!allowsConcurrentWriteTransactions())(
		"makes a write to a locked run wait until the locking transaction ends",
		() =>
			withHarness(async ({ context, repos: primaryRepos, publisher }) =>
				withRepos((secondaryRepos) =>
					withRepos(async (readerRepos) => {
						const daemonContext = daemonContextFactory.build();
						const { runId, revisionWhenClaimed, attemptsWhenClaimed } = await seedClaimedRun({
							namespaceRequestContext: context,
							repos: primaryRepos,
							publisher,
						});

						const runLocked = createBinaryLatch();
						const endPrimaryTx = createBinaryLatch();
						const primaryPromise = primaryRepos.transaction(async (txRepos) => {
							await txRepos.workflowRun.bulkLock(daemonContext, [runId]);
							runLocked.signal();
							await endPrimaryTx.wait();
						});
						await runLocked.wait();

						const releasePromise = secondaryRepos.workflowRun.bulkReleaseToQueued(daemonContext, [runId]);
						// Absence check: gives the release time to land before the run is read.
						expect(await settleWithin(releasePromise, 100)).toBe(false);
						expect(await readerRepos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual({
							id: runId,
							revision: revisionWhenClaimed,
							status: "running",
						});

						endPrimaryTx.signal();
						await primaryPromise;
						expect(await releasePromise).toEqual([
							{
								id: runId,
								namespaceId: context.namespaceId,
								revision: revisionWhenClaimed + 1,
								attempts: attemptsWhenClaimed,
							},
						]);
					})
				)
			)
	);

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"locks from the highest id down, so two transactions locking the same runs in opposite orders both commit",
		() =>
			withHarness(async ({ context, repos: primaryRepos, publisher }) =>
				withRepos(async (secondaryRepos) => {
					const daemonContext = daemonContextFactory.build();
					// The lower-id run is inserted first, so a read in table order meets it before the higher-id one.
					const { runId: lowerIdRunId } = await withFakeClock(1_000_000 as TimestampMs, () =>
						seedClaimedRun({ namespaceRequestContext: context, repos: primaryRepos, publisher })
					);
					const { runId: higherIdRunId } = await withFakeClock(2_000_000 as TimestampMs, () =>
						seedClaimedRun({ namespaceRequestContext: context, repos: primaryRepos, publisher })
					);

					const higherIdRunLocked = createBinaryLatch();
					const lockLowerIdRun = createBinaryLatch();
					const primaryPromise = primaryRepos.transaction(async (txRepos) => {
						await txRepos.workflowRun.bulkLock(daemonContext, [higherIdRunId]);
						higherIdRunLocked.signal();
						await lockLowerIdRun.wait();
						await txRepos.workflowRun.bulkLock(daemonContext, [lowerIdRunId]);
					});
					await higherIdRunLocked.wait();

					const secondaryPromise = secondaryRepos.transaction((txRepos) =>
						txRepos.workflowRun.bulkLock(daemonContext, [lowerIdRunId, higherIdRunId])
					);
					// Gives the second lock time to reach the database while the higher-id run is held.
					expect(await settleWithin(secondaryPromise, 100)).toBe(false);

					lockLowerIdRun.signal();
					await expect(primaryPromise).resolves.toBeUndefined();
					await expect(secondaryPromise).resolves.toBeUndefined();
				})
			)
	);
});

describe("bulkReleaseToQueued", () => {
	test("returns running runs to queued and returns each run's namespace, revision and attempts", () =>
		withHarness(async ({ context, db, repos, publisher }) => {
			const { runId, revisionWhenClaimed, attemptsWhenClaimed } = await seedClaimedRun({
				namespaceRequestContext: context,
				repos,
				publisher,
			});

			expect(await repos.workflowRun.bulkReleaseToQueued(daemonContextFactory.build(), [runId])).toEqual([
				{
					id: runId,
					namespaceId: context.namespaceId,
					revision: revisionWhenClaimed + 1,
					attempts: attemptsWhenClaimed,
				},
			]);
			expect(await readWorkflowRunDueTimes(db, runId)).toEqual(NO_DUE_TIMES);
			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual({
				id: runId,
				revision: revisionWhenClaimed + 1,
				status: "queued",
			});
		}));

	test("keeps when the runs it releases started awaiting a fix", () =>
		withHarness(async ({ context, db, repos, publisher }) => {
			const { runId } = await seedClaimedRecheckRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ startedAwaitingFixAt }
			);

			expect(await repos.workflowRun.bulkReleaseToQueued(daemonContextFactory.build(), [runId])).toEqual([
				expect.objectContaining({ id: runId }),
			]);

			expect(await readWorkflowRunStartedAwaitingFixAt(db, runId)).toBe(startedAwaitingFixAt);
		}));

	for (const [status, seedRun] of runSeedsForStatusesOtherThan("running")) {
		test(`leaves a ${status} run alone`, () =>
			withHarness(async ({ context, repos, publisher }) => {
				const { runId } = await seedRun({ repos, namespaceRequestContext: context, publisher });
				const rowBefore = await getRunRow(repos, context.namespaceId, runId);
				expect(rowBefore).toEqual(expect.objectContaining({ status }));

				expect(await repos.workflowRun.bulkReleaseToQueued(daemonContextFactory.build(), [runId])).toEqual([]);
				expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual(rowBefore);
			}));
	}
});

describe("bulkSetLatestStateTransitionId", () => {
	test("points each given run at its transition and leaves the others", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const firstRun = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const secondRun = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const bystanderRun = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const bystanderBefore = await repos.workflowRun.getByIdWithState({
				namespaceId: context.namespaceId,
				id: bystanderRun.runId,
			});
			const firstTransitionId = ulid();
			const secondTransitionId = ulid();
			await repos.workflowRunOrTaskStateTransition.appendBatch([
				{
					id: firstTransitionId,
					workflowRunId: firstRun.runId,
					type: "workflow_run",
					attempt: firstRun.attemptsWhenClaimed,
					revision: firstRun.revisionWhenClaimed + 1,
					state: { status: "paused" },
				},
				{
					id: secondTransitionId,
					workflowRunId: secondRun.runId,
					type: "workflow_run",
					attempt: secondRun.attemptsWhenClaimed,
					revision: secondRun.revisionWhenClaimed + 1,
					state: { status: "paused" },
				},
			]);

			await repos.workflowRun.bulkSetLatestStateTransitionId([
				{
					filter: { namespaceId: context.namespaceId, id: firstRun.runId },
					update: { stateTransitionId: firstTransitionId },
				},
				{
					filter: { namespaceId: context.namespaceId, id: secondRun.runId },
					update: { stateTransitionId: secondTransitionId },
				},
			]);

			expect(
				await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: firstRun.runId })
			).toEqual({
				run: expect.objectContaining({ id: firstRun.runId, latestStateTransitionId: firstTransitionId }),
				state: { status: "paused" },
			});
			expect(
				await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: secondRun.runId })
			).toEqual({
				run: expect.objectContaining({ id: secondRun.runId, latestStateTransitionId: secondTransitionId }),
				state: { status: "paused" },
			});
			expect(
				await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: bystanderRun.runId })
			).toEqual(bystanderBefore);
		}));
});
