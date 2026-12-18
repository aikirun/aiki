import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { WorkflowRunId } from "@aikirun/types/workflow/run";
import { describe, expect, test } from "vitest";

import { daemonContextFactory } from "../../../testing/data-factory/middleware/context";
import { createServiceHarness } from "../../../testing/harness";
import { seedClaimedRun, seedSleepingRun } from "../../../testing/seed/run";

const withHarness = createServiceHarness();

function orderByDuration(a: { durationMs: number }, b: { durationMs: number }): number {
	return a.durationMs - b.durationMs;
}

describe("sleep repository create", () => {
	test("rejects a second sleeping sleep for a run", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, wakeupAt } = await seedSleepingRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ durationMs: 60_000 }
			);

			await expect(
				repos.sleep.create({
					id: "01-second-sleep",
					workflowRunId: runId,
					status: "sleeping",
					durationMs: 30_000,
					wakeupAt: (wakeupAt + 1) as TimestampMs,
				})
			).rejects.toThrow();
			expect(await repos.sleep.listByWorkflowRunId(runId as WorkflowRunId)).toEqual([
				expect.objectContaining({ workflowRunId: runId, status: "sleeping", durationMs: 60_000, wakeupAt }),
			]);
		}));
});

describe("sleep repository listByWorkflowRunId", () => {
	test("lists the run's sleeps in id order, leaving out other runs' sleeps", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId } = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			await seedSleepingRun({ namespaceRequestContext: context, repos, publisher }, { durationMs: 60_000 });
			await repos.sleep.create({
				id: "02-cancelled-sleep",
				workflowRunId: runId,
				status: "cancelled",
				durationMs: 60_000,
				wakeupAt: 1_000_000 as TimestampMs,
				cancelledAt: 2_000_000 as TimestampMs,
			});
			await repos.sleep.create({
				id: "01-completed-sleep",
				workflowRunId: runId,
				status: "completed",
				durationMs: 60_000,
				wakeupAt: 1_000_000 as TimestampMs,
				completedAt: 3_000_000 as TimestampMs,
			});

			expect(await repos.sleep.listByWorkflowRunId(runId as WorkflowRunId)).toEqual([
				expect.objectContaining({ id: "01-completed-sleep", workflowRunId: runId, status: "completed" }),
				expect.objectContaining({ id: "02-cancelled-sleep", workflowRunId: runId, status: "cancelled" }),
			]);
		}));
});

describe("sleep repository bulkCompleteByWorkflowRunIds", () => {
	test("completes the sleeping sleep of each given run and leaves finalized sleeps and other runs' sleeps untouched", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const sleepingRun = await seedSleepingRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ durationMs: 60_000 }
			);
			await repos.sleep.create({
				id: "01-warmup-cancelled",
				workflowRunId: sleepingRun.runId,
				status: "cancelled",
				durationMs: 30_000,
				wakeupAt: 1_000_000 as TimestampMs,
				cancelledAt: 2_000_000 as TimestampMs,
			});
			await repos.sleep.create({
				id: "02-stretch-completed",
				workflowRunId: sleepingRun.runId,
				status: "completed",
				durationMs: 90_000,
				wakeupAt: 1_000_000 as TimestampMs,
				completedAt: 2_000_000 as TimestampMs,
			});
			const otherSleepingRun = await seedSleepingRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ durationMs: 60_000 }
			);
			const completedAt = 3_000_000 as TimestampMs;

			await repos.sleep.bulkCompleteByWorkflowRunIds(daemonContextFactory.build(), [sleepingRun.runId], completedAt);

			const sleepingRunSleeps = await repos.sleep.listByWorkflowRunId(sleepingRun.runId as WorkflowRunId);
			expect([...sleepingRunSleeps].sort(orderByDuration)).toEqual([
				expect.objectContaining({
					id: "01-warmup-cancelled",
					status: "cancelled",
					cancelledAt: 2_000_000,
					completedAt: null,
				}),
				expect.objectContaining({ durationMs: 60_000, status: "completed", completedAt, cancelledAt: null }),
				expect.objectContaining({
					id: "02-stretch-completed",
					status: "completed",
					completedAt: 2_000_000,
					cancelledAt: null,
				}),
			]);
			expect(await repos.sleep.listByWorkflowRunId(otherSleepingRun.runId as WorkflowRunId)).toEqual([
				expect.objectContaining({ status: "sleeping", completedAt: null, cancelledAt: null }),
			]);
		}));
});

describe("sleep repository bulkCancelByWorkflowRunIds", () => {
	test("cancels the sleeping sleep of each given run and leaves finalized sleeps and other runs' sleeps untouched", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const sleepingRun = await seedSleepingRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ durationMs: 60_000 }
			);
			await repos.sleep.create({
				id: "01-warmup-cancelled",
				workflowRunId: sleepingRun.runId,
				status: "cancelled",
				durationMs: 30_000,
				wakeupAt: 1_000_000 as TimestampMs,
				cancelledAt: 2_000_000 as TimestampMs,
			});
			await repos.sleep.create({
				id: "02-stretch-completed",
				workflowRunId: sleepingRun.runId,
				status: "completed",
				durationMs: 90_000,
				wakeupAt: 1_000_000 as TimestampMs,
				completedAt: 2_000_000 as TimestampMs,
			});
			const otherSleepingRun = await seedSleepingRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ durationMs: 60_000 }
			);
			const cancelledAt = 3_000_000 as TimestampMs;

			await repos.sleep.bulkCancelByWorkflowRunIds([sleepingRun.runId], cancelledAt);

			const sleepingRunSleeps = await repos.sleep.listByWorkflowRunId(sleepingRun.runId as WorkflowRunId);
			expect([...sleepingRunSleeps].sort(orderByDuration)).toEqual([
				expect.objectContaining({
					id: "01-warmup-cancelled",
					status: "cancelled",
					cancelledAt: 2_000_000,
					completedAt: null,
				}),
				expect.objectContaining({ durationMs: 60_000, status: "cancelled", cancelledAt, completedAt: null }),
				expect.objectContaining({
					id: "02-stretch-completed",
					status: "completed",
					completedAt: 2_000_000,
					cancelledAt: null,
				}),
			]);
			expect(await repos.sleep.listByWorkflowRunId(otherSleepingRun.runId as WorkflowRunId)).toEqual([
				expect.objectContaining({ status: "sleeping", completedAt: null, cancelledAt: null }),
			]);
		}));
});
