import type { NamespaceId } from "@aikirun/types/namespace";
import type { WorkflowRunState } from "@aikirun/types/workflow/run";
import type { TaskState } from "@aikirun/types/workflow/task";
import { ulid } from "ulidx";
import { describe, expect, test } from "vitest";

import { createWorkflowRunStateMachine } from "../../../service/state-machine/workflow-run-state-machine";
import { handlerConfigProvider } from "../../../testing/config";
import { createServiceHarness } from "../../../testing/harness";
import { seedClaimedRun, seedCompletedRun, seedScheduledRun } from "../../../testing/seed/run";
import {
	seedAwaitingTaskRetryRun,
	seedCompletedTask,
	seedRunningTask,
	seedRunningTaskOnRun,
	seedSiblingAwaitingRetryTasks,
} from "../../../testing/seed/task";
import type { Repositories } from "../types";

const withHarness = createServiceHarness();

const ONE_MINUTE = 60_000;

function orderById(a: { id: string }, b: { id: string }): number {
	return a.id < b.id ? -1 : 1;
}

async function getRunLatestTransitionId(repos: Repositories, namespaceId: NamespaceId, runId: string): Promise<string> {
	const result = await repos.workflowRun.getByIdWithState({ namespaceId, id: runId });
	if (!result) {
		throw new Error(`Run not found: ${runId}`);
	}
	return result.run.latestStateTransitionId;
}

async function getTaskLatestTransitionId(
	repos: Repositories,
	params: { id: string; workflowRunId: string }
): Promise<string> {
	const row = await repos.task.getById(params);
	if (!row) {
		throw new Error(`Task not found: ${params.id}`);
	}
	return row.latestStateTransitionId;
}

describe("workflow run or task state transition repository getById", () => {
	test("returns null for an unknown id", () =>
		withHarness(async ({ repos }) => {
			const absentTransitionId = ulid();

			expect(await repos.workflowRunOrTaskStateTransition.getById(absentTransitionId)).toBeNull();
		}));

	test("returns a run's transition with its state", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId } = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const transitionId = await getRunLatestTransitionId(repos, context.namespaceId, runId);

			expect(await repos.workflowRunOrTaskStateTransition.getById(transitionId)).toEqual(
				expect.objectContaining({
					id: transitionId,
					type: "workflow_run",
					workflowRunId: runId,
					attempt: 1,
					taskId: null,
					status: "running",
					state: { status: "running" },
				})
			);
		}));

	test("returns a task's transition with its task id", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, taskInfo } = await seedRunningTask({ namespaceRequestContext: context, repos, publisher });
			const transitionId = await getTaskLatestTransitionId(repos, { id: taskInfo.id, workflowRunId: runId });

			expect(await repos.workflowRunOrTaskStateTransition.getById(transitionId)).toEqual(
				expect.objectContaining({
					id: transitionId,
					type: "task",
					taskId: taskInfo.id,
					workflowRunId: runId,
					attempt: 1,
					status: "running",
					state: { status: "running" },
				})
			);
		}));

	test("returns a completed run's state carrying the output key", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId } = await seedCompletedRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ output: undefined }
			);
			const transitionId = await getRunLatestTransitionId(repos, context.namespaceId, runId);

			const row = await repos.workflowRunOrTaskStateTransition.getById(transitionId);

			expect(row?.state).toHaveProperty("output");
			expect(row?.state).toEqual({ status: "completed", output: undefined, definitionOutputCodecApplied: false });
		}));

	test("defaults definitionOutputCodecApplied to false when a completed run's state was stored without it", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed, attemptsWhenClaimed } = await seedClaimedRun({
				namespaceRequestContext: context,
				repos,
				publisher,
			});
			const transitionId = ulid();
			// Pre-flag completed rows omitted definitionOutputCodecApplied; bypass the type to store one.
			await repos.workflowRunOrTaskStateTransition.append({
				id: transitionId,
				type: "workflow_run",
				workflowRunId: runId,
				attempt: attemptsWhenClaimed,
				revision: revisionWhenClaimed + 1,
				state: { status: "completed" } as unknown as WorkflowRunState,
			});

			const row = await repos.workflowRunOrTaskStateTransition.getById(transitionId);

			expect(row?.state).toEqual({ status: "completed", output: undefined, definitionOutputCodecApplied: false });
		}));

	test("fills in the duration of a sleeping run state stored without one", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed, attemptsWhenClaimed } = await seedClaimedRun({
				namespaceRequestContext: context,
				repos,
				publisher,
			});
			const transitionId = ulid(1_000_000);
			// Sleeping states saved before they carried the duration omit it; bypass the type to store one.
			await repos.workflowRunOrTaskStateTransition.append({
				id: transitionId,
				type: "workflow_run",
				workflowRunId: runId,
				attempt: attemptsWhenClaimed,
				revision: revisionWhenClaimed + 1,
				state: { status: "sleeping", wakeupAt: 1_090_000 } as unknown as WorkflowRunState,
			});

			const row = await repos.workflowRunOrTaskStateTransition.getById(transitionId);

			expect(row?.state).toEqual({
				status: "sleeping",
				durationMs: 90_000,
				wakeupAt: 1_090_000,
			});
		}));

	test("returns a completed task's state carrying the output key", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, taskInfo } = await seedCompletedTask(
				{ namespaceRequestContext: context, repos, publisher },
				{ output: undefined }
			);
			const transitionId = await getTaskLatestTransitionId(repos, { id: taskInfo.id, workflowRunId: runId });

			const row = await repos.workflowRunOrTaskStateTransition.getById(transitionId);

			expect(row?.state).toHaveProperty("output");
			expect(row?.state).toEqual({ status: "completed", output: undefined, definitionOutputCodecApplied: false });
		}));

	test("returns a completed task's state carrying definitionOutputCodecApplied when the stored JSON omitted it", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed, taskInfo, latestSequence } = await seedRunningTask({
				namespaceRequestContext: context,
				repos,
				publisher,
			});
			const transitionId = ulid();
			// Pre-flag completed JSON has neither output nor definitionOutputCodecApplied.
			await repos.workflowRunOrTaskStateTransition.append({
				id: transitionId,
				workflowRunId: runId,
				type: "task",
				taskId: taskInfo.id,
				attempt: 1,
				revision: revisionWhenClaimed,
				sequence: latestSequence + 1,
				state: { status: "completed" } as TaskState,
			});

			const row = await repos.workflowRunOrTaskStateTransition.getById(transitionId);

			expect(row?.state).toEqual({ status: "completed", output: undefined, definitionOutputCodecApplied: false });
		}));
});

describe("workflow run or task state transition repository getByIds", () => {
	test("returns each known id's transition, whatever its type, and ignores unknown ids", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, taskInfo } = await seedRunningTask({ namespaceRequestContext: context, repos, publisher });
			const runTransitionId = await getRunLatestTransitionId(repos, context.namespaceId, runId);
			const taskTransitionId = await getTaskLatestTransitionId(repos, { id: taskInfo.id, workflowRunId: runId });
			const absentTransitionId = ulid();

			const rows = await repos.workflowRunOrTaskStateTransition.getByIds([
				runTransitionId,
				taskTransitionId,
				absentTransitionId,
			]);

			expect([...rows].sort(orderById)).toEqual(
				[
					{
						id: runTransitionId,
						type: "workflow_run",
						workflowRunId: runId,
						attempt: 1,
						taskId: null,
						status: "running",
						state: { status: "running" },
					},
					{
						id: taskTransitionId,
						type: "task",
						workflowRunId: runId,
						attempt: 1,
						taskId: taskInfo.id,
						status: "running",
						state: { status: "running" },
					},
				]
					.sort(orderById)
					.map((row) => expect.objectContaining(row))
			);
		}));

	test("returns a completed run's state carrying the output key", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId } = await seedCompletedRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ output: undefined }
			);
			const transitionId = await getRunLatestTransitionId(repos, context.namespaceId, runId);

			const rows = await repos.workflowRunOrTaskStateTransition.getByIds([transitionId]);

			expect(rows).toEqual([
				expect.objectContaining({
					id: transitionId,
					state: { status: "completed", output: undefined, definitionOutputCodecApplied: false },
				}),
			]);
			expect(rows.find((row) => row.id === transitionId)?.state).toHaveProperty("output");
		}));
});

describe("workflow run or task state transition repository getLatestSequence", () => {
	test("returns the highest sequence among the revision's task transitions", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed } = await seedSiblingAwaitingRetryTasks(
				{ namespaceRequestContext: context, repos, publisher },
				{ firstNextAttemptAt: 3_000_000, siblingNextAttemptAt: 4_000_000 }
			);

			// The seed's worker sent the first task's creation and retry wait as 1 and 2, then its
			// sibling's as 3 and 4.
			expect(await repos.workflowRunOrTaskStateTransition.getLatestSequence(runId, revisionWhenClaimed)).toBe(4);
		}));

	test("returns null at a revision no task transition was written at, even when an earlier revision has some", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenSuspended } = await seedAwaitingTaskRetryRun(
				{ namespaceRequestContext: context, repos, publisher },
				{ nextAttemptAt: 3_000_000 }
			);

			expect(await repos.workflowRunOrTaskStateTransition.getLatestSequence(runId, revisionWhenSuspended)).toBeNull();
		}));
});

describe("workflow run or task state transition repository listByRunId", () => {
	test("lists the run's own and its tasks' transitions newest first", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, taskInfo } = await seedRunningTask({ namespaceRequestContext: context, repos, publisher });

			expect(await repos.workflowRunOrTaskStateTransition.listByRunId(runId)).toEqual({
				rows: [
					expect.objectContaining({ type: "task", taskId: taskInfo.id, workflowRunId: runId, status: "running" }),
					expect.objectContaining({ type: "workflow_run", workflowRunId: runId, status: "running" }),
					expect.objectContaining({ type: "workflow_run", workflowRunId: runId, status: "queued" }),
					expect.objectContaining({ type: "workflow_run", workflowRunId: runId, status: "scheduled" }),
				],
			});
		}));

	test("lists oldest first when asked", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, taskInfo } = await seedRunningTask({ namespaceRequestContext: context, repos, publisher });

			expect(await repos.workflowRunOrTaskStateTransition.listByRunId(runId, 50, undefined, { order: "asc" })).toEqual({
				rows: [
					expect.objectContaining({ type: "workflow_run", status: "scheduled" }),
					expect.objectContaining({ type: "workflow_run", status: "queued" }),
					expect.objectContaining({ type: "workflow_run", status: "running" }),
					expect.objectContaining({ type: "task", taskId: taskInfo.id, status: "running" }),
				],
			});
		}));

	test("lists the transitions after a run transition, oldest first", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed, taskInfo } = await seedRunningTask({
				namespaceRequestContext: context,
				repos,
				publisher,
			});
			const runningTransitionId = await getRunLatestTransitionId(repos, context.namespaceId, runId);
			// A running → running transition moves only the revision
			const { revision: nextRevision } = await createWorkflowRunStateMachine({
				repos,
				configProvider: handlerConfigProvider,
			}).transitionState(context, {
				type: "optimistic",
				id: runId,
				state: { status: "running" },
				expectedRevision: revisionWhenClaimed,
			});

			const { rows } = await repos.workflowRunOrTaskStateTransition.listByRunId(
				runId,
				50,
				{ id: runningTransitionId, revision: revisionWhenClaimed, type: "workflow_run", sequence: null },
				{ order: "asc" }
			);

			expect(rows).toEqual([
				expect.objectContaining({ type: "task", taskId: taskInfo.id, status: "running" }),
				expect.objectContaining({ type: "workflow_run", status: "running", revision: nextRevision }),
			]);
		}));

	test("lists the transitions after a task transition, oldest first", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed, taskInfo, latestSequence } = await seedRunningTask({
				namespaceRequestContext: context,
				repos,
				publisher,
			});
			const taskTransitionId = await getTaskLatestTransitionId(repos, { id: taskInfo.id, workflowRunId: runId });
			const { taskInfo: siblingTaskInfo } = await seedRunningTaskOnRun(
				{ repos, namespaceRequestContext: context },
				{ runId, revisionWhenClaimed, latestSequence },
				{ taskName: "send-receipt", input: { orderId: "order-1" } }
			);

			const { rows } = await repos.workflowRunOrTaskStateTransition.listByRunId(
				runId,
				50,
				{ id: taskTransitionId, revision: revisionWhenClaimed, type: "task", sequence: latestSequence },
				{ order: "asc" }
			);

			expect(rows).toEqual([expect.objectContaining({ type: "task", taskId: siblingTaskInfo.id, status: "running" })]);
		}));

	test("lists the transitions after a task transition, newest first", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed, taskInfo, latestSequence } = await seedCompletedTask({
				namespaceRequestContext: context,
				repos,
				publisher,
			});
			const completedTaskTransitionId = await getTaskLatestTransitionId(repos, {
				id: taskInfo.id,
				workflowRunId: runId,
			});

			const { rows } = await repos.workflowRunOrTaskStateTransition.listByRunId(runId, 50, {
				id: completedTaskTransitionId,
				revision: revisionWhenClaimed,
				type: "task",
				sequence: latestSequence,
			});

			expect(rows).toEqual([
				expect.objectContaining({ type: "task", taskId: taskInfo.id, status: "running" }),
				expect.objectContaining({ type: "workflow_run", status: "running" }),
				expect.objectContaining({ type: "workflow_run", status: "queued" }),
				expect.objectContaining({ type: "workflow_run", status: "scheduled" }),
			]);
		}));

	test("lists a revision's task transitions after its run transition, in sequence order whatever their ids", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, revisionWhenClaimed, taskInfo, latestSequence } = await seedRunningTask({
				namespaceRequestContext: context,
				repos,
				publisher,
			});
			const runningTransitionId = await getRunLatestTransitionId(repos, context.namespaceId, runId);
			const createdTaskTransitionId = await getTaskLatestTransitionId(repos, { id: taskInfo.id, workflowRunId: runId });
			const olderTaskTransitionId = ulid(Date.now() - ONE_MINUTE);
			await repos.workflowRunOrTaskStateTransition.append({
				id: olderTaskTransitionId,
				workflowRunId: runId,
				type: "task",
				taskId: taskInfo.id,
				attempt: 1,
				revision: revisionWhenClaimed,
				sequence: latestSequence + 1,
				state: { status: "completed", definitionOutputCodecApplied: false },
			});

			const { rows } = await repos.workflowRunOrTaskStateTransition.listByRunId(runId, 50, undefined, { order: "asc" });

			expect(rows.map((row) => row.id).slice(2)).toEqual([
				runningTransitionId,
				createdTaskTransitionId,
				olderTaskTransitionId,
			]);
		}));

	test("lists a discarded task right after the run transition that discarded it", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const { runId, taskInfo } = await seedRunningTask({ namespaceRequestContext: context, repos, publisher });
			const workflowRunStateMachine = createWorkflowRunStateMachine({
				repos,
				configProvider: handlerConfigProvider,
			});
			await workflowRunStateMachine.transitionState(context, {
				type: "pessimistic",
				id: runId,
				state: { status: "cancelled" },
			});

			const { rows } = await repos.workflowRunOrTaskStateTransition.listByRunId(runId, 2);

			expect(rows).toEqual([
				expect.objectContaining({ type: "task", taskId: taskInfo.id, status: "discarded" }),
				expect.objectContaining({ type: "workflow_run", status: "cancelled" }),
			]);
		}));

	test("leaves out other runs' transitions", () =>
		withHarness(async ({ context, repos }) => {
			const { runId } = await seedScheduledRun({ repos, namespaceRequestContext: context });
			await seedScheduledRun({ repos, namespaceRequestContext: context });

			expect(await repos.workflowRunOrTaskStateTransition.listByRunId(runId)).toEqual({
				rows: [expect.objectContaining({ workflowRunId: runId, status: "scheduled" })],
			});
		}));
});
