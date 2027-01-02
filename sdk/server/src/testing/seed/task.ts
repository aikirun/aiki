import { hashInput } from "@aikirun/lib/crypto";
import type { FakePublisher } from "@aikirun/testing/infra/queue";
import { asOpaquePayload } from "@aikirun/testing/payload";
import type { TaskStatus } from "@aikirun/types/workflow/task";

import { type SeedRunDeps, type SeedRunOverrides, seedClaimedRun, transitionRunToAwaitingFix } from "./run";
import { defaultServerRuntimeConfig } from "../../config/runtime";
import { recoverOverdueOutboxEntries } from "../../daemon/recover-overdue-outbox-entries";
import { discardStaleTasks } from "../../service/discard-stale-tasks";
import { createTaskStateMachine } from "../../service/state-machine/task-state-machine";
import { createWorkflowRunStateMachine } from "../../service/state-machine/workflow-run-state-machine";
import { withFakeClock } from "../clock";
import { handlerConfigProvider } from "../config";
import { daemonContextFactory, namespaceRequestContextFactory } from "../data-factory/middleware/context";

const seededTask = {
	name: "reserve-inventory",
	input: { sku: "SKU-42", quantity: 3 },
	output: { reservationId: "rsv-1" },
} as const;

/**
 * Creates a running task on a run that is already claimed.
 * `latestSequence` is the number of the latest task transition at `revisionWhenClaimed`, if there is one.
 */
export async function seedRunningTaskOnRun(
	deps: Pick<SeedRunDeps, "repos" | "namespaceRequestContext">,
	run: { runId: string; revisionWhenClaimed: number; latestSequence?: number },
	params: { taskName: string; input: unknown }
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const sequence = (run.latestSequence ?? 0) + 1;

	const taskStateMachine = createTaskStateMachine({ repos });
	const taskInfo = await taskStateMachine.transitionState(namespaceRequestContext, {
		type: "create",
		workflowRunId: run.runId,
		expectedWorkflowRunRevision: run.revisionWhenClaimed,
		sequence,
		taskName: params.taskName,
		input: asOpaquePayload(params.input),
		inputHash: hashInput(params.input),
	});

	return { taskInfo, taskInput: params.input, latestSequence: sequence };
}

/**
 * Creates one task in each status an attempt can leave behind, `running`, `awaiting_retry`, `completed` and
 * `failed`, on a run that is already claimed.
 */
export async function seedTaskInEachStatusOnRun(
	deps: Pick<SeedRunDeps, "repos" | "namespaceRequestContext">,
	run: { runId: string; revisionWhenClaimed: number }
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();

	const runningTask = await seedRunningTaskOnRun({ repos, namespaceRequestContext }, run, {
		taskName: seededTask.name,
		input: seededTask.input,
	});
	const taskToRetry = await seedRunningTaskOnRun(
		{ repos, namespaceRequestContext },
		{ ...run, latestSequence: runningTask.latestSequence },
		{ taskName: "charge-payment", input: { invoiceId: "inv-9" } }
	);
	const taskToComplete = await seedRunningTaskOnRun(
		{ repos, namespaceRequestContext },
		{ ...run, latestSequence: taskToRetry.latestSequence },
		{ taskName: "book-courier", input: { parcelId: "pcl-5" } }
	);
	const taskToFail = await seedRunningTaskOnRun(
		{ repos, namespaceRequestContext },
		{ ...run, latestSequence: taskToComplete.latestSequence },
		{ taskName: "send-receipt", input: { receiptId: "rcp-3" } }
	);

	const taskStateMachine = createTaskStateMachine({ repos });
	await taskStateMachine.transitionState(namespaceRequestContext, {
		id: taskToRetry.taskInfo.id,
		workflowRunId: run.runId,
		expectedWorkflowRunRevision: run.revisionWhenClaimed,
		sequence: taskToFail.latestSequence + 1,
		attempts: 1,
		state: {
			status: "awaiting_retry",
			error: { name: "Error", message: "payment gateway unavailable" },
			nextAttemptInMs: 60_000,
		},
	});
	await taskStateMachine.transitionState(namespaceRequestContext, {
		id: taskToComplete.taskInfo.id,
		workflowRunId: run.runId,
		expectedWorkflowRunRevision: run.revisionWhenClaimed,
		sequence: taskToFail.latestSequence + 2,
		attempts: 1,
		state: {
			status: "completed",
			output: asOpaquePayload({ trackingId: "trk-8" }),
			definitionOutputCodecApplied: false,
		},
	});
	await taskStateMachine.transitionState(namespaceRequestContext, {
		id: taskToFail.taskInfo.id,
		workflowRunId: run.runId,
		expectedWorkflowRunRevision: run.revisionWhenClaimed,
		sequence: taskToFail.latestSequence + 3,
		attempts: 1,
		state: { status: "failed", error: { name: "Error", message: "mail server rejected the receipt" } },
	});

	return {
		latestSequence: taskToFail.latestSequence + 3,
		taskIdByStatus: {
			running: runningTask.taskInfo.id,
			awaiting_retry: taskToRetry.taskInfo.id,
			completed: taskToComplete.taskInfo.id,
			failed: taskToFail.taskInfo.id,
		} satisfies Record<Exclude<TaskStatus, "discarded">, string>,
	};
}

export async function seedRunningTask(deps: SeedRunDeps & { publisher: FakePublisher }, overrides?: SeedRunOverrides) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedClaimedRun({ ...deps, namespaceRequestContext }, overrides);

	const task = await seedRunningTaskOnRun({ repos, namespaceRequestContext }, seeded, {
		taskName: seededTask.name,
		input: seededTask.input,
	});

	return { ...seeded, ...task };
}

/** A run whose only task has been discarded, the way cancelling the run discards its tasks. */
export async function seedDiscardedTask(
	deps: SeedRunDeps & { publisher: FakePublisher },
	overrides?: SeedRunOverrides
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedRunningTask({ ...deps, namespaceRequestContext }, overrides);

	await repos.transaction((txRepos) =>
		discardStaleTasks([{ id: seeded.runId, revision: seeded.revisionWhenClaimed }], ["running"], txRepos)
	);

	return seeded;
}

/** An `awaiting_retry` task on a run that is not suspended yet — the state between the task's retry and the run's suspension. */
export async function seedAwaitingRetryTask(
	deps: SeedRunDeps & { publisher: FakePublisher },
	params: { nextAttemptAt: number },
	overrides?: SeedRunOverrides
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedRunningTask({ ...deps, namespaceRequestContext }, overrides);

	const taskStateMachine = createTaskStateMachine({ repos });
	const sequence = seeded.latestSequence + 1;
	// The transition takes a relative delay, so a frozen clock turns the authored absolute
	// due time into that delay. Frozen at 1, not 0: bun's setSystemTime treats the zero
	// timestamp as a reset to the real clock.
	const taskInfo = await withFakeClock(1, () =>
		taskStateMachine.transitionState(namespaceRequestContext, {
			id: seeded.taskInfo.id,
			workflowRunId: seeded.runId,
			expectedWorkflowRunRevision: seeded.revisionWhenClaimed,
			sequence,
			attempts: 1,
			state: {
				status: "awaiting_retry",
				error: { name: "Error", message: "inventory service unavailable" },
				nextAttemptInMs: params.nextAttemptAt - 1,
			},
		})
	);

	return { ...seeded, taskInfo, latestSequence: sequence, nextAttemptAt: params.nextAttemptAt };
}

/**
 * Two `awaiting_retry` tasks on one running run.
 */
export async function seedSiblingAwaitingRetryTasks(
	deps: SeedRunDeps & { publisher: FakePublisher },
	params: { firstNextAttemptAt: number; siblingNextAttemptAt: number }
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedAwaitingRetryTask(
		{ ...deps, namespaceRequestContext },
		{ nextAttemptAt: params.firstNextAttemptAt }
	);

	const createdSibling = await seedRunningTaskOnRun({ repos, namespaceRequestContext }, seeded, {
		taskName: "charge-payment",
		input: { invoiceId: "inv-9" },
	});
	const taskStateMachine = createTaskStateMachine({ repos });
	const sequence = createdSibling.latestSequence + 1;
	const siblingTaskInfo = await withFakeClock(1, () =>
		taskStateMachine.transitionState(namespaceRequestContext, {
			id: createdSibling.taskInfo.id,
			workflowRunId: seeded.runId,
			expectedWorkflowRunRevision: seeded.revisionWhenClaimed,
			sequence,
			attempts: 1,
			state: {
				status: "awaiting_retry",
				error: { name: "Error", message: "payment gateway unavailable" },
				nextAttemptInMs: params.siblingNextAttemptAt - 1,
			},
		})
	);

	return {
		...seeded,
		siblingTaskInfo,
		latestSequence: sequence,
		siblingNextAttemptAt: params.siblingNextAttemptAt,
	};
}

/** A run suspended in `awaiting_task_retry`, with one `awaiting_retry` task carrying the deadline. */
export async function seedAwaitingTaskRetryRun(
	deps: SeedRunDeps & { publisher: FakePublisher },
	params: { nextAttemptAt: number },
	overrides?: SeedRunOverrides
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedAwaitingRetryTask(
		{ ...deps, namespaceRequestContext },
		{ nextAttemptAt: params.nextAttemptAt },
		overrides
	);

	const workflowRunStateMachine = createWorkflowRunStateMachine({
		repos,
		configProvider: handlerConfigProvider,
	});
	const suspendedRun = await workflowRunStateMachine.transitionState(namespaceRequestContext, {
		type: "optimistic",
		id: seeded.runId,
		state: { status: "awaiting_task_retry" },
		expectedRevision: seeded.revisionWhenClaimed,
	});

	return { ...seeded, revisionWhenSuspended: suspendedRun.revision };
}

/**
 * A run in `awaiting_retry` because one of its tasks failed, with a sibling task left in each other
 * status an attempt can leave behind: `running`, `awaiting_retry` and `completed`.
 */
export async function seedAwaitingRetryRunAfterTaskFailure(
	deps: SeedRunDeps & { publisher: FakePublisher },
	params: { nextAttemptAt: number }
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedClaimedRun({ ...deps, namespaceRequestContext });
	const { taskIdByStatus } = await seedTaskInEachStatusOnRun({ repos, namespaceRequestContext }, seeded);

	const workflowRunStateMachine = createWorkflowRunStateMachine({
		repos,
		configProvider: handlerConfigProvider,
	});
	// The transition takes a relative delay, so a frozen clock turns the authored absolute
	// due time into that delay. Frozen at 1, not 0: bun's setSystemTime treats the zero
	// timestamp as a reset to the real clock.
	const suspendedRun = await withFakeClock(1, () =>
		workflowRunStateMachine.transitionState(namespaceRequestContext, {
			type: "optimistic",
			id: seeded.runId,
			state: {
				status: "awaiting_retry",
				cause: "task",
				taskId: taskIdByStatus.failed,
				nextAttemptInMs: params.nextAttemptAt - 1,
			},
			expectedRevision: seeded.revisionWhenClaimed,
		})
	);

	return {
		...seeded,
		nextAttemptAt: params.nextAttemptAt,
		revisionWhenSuspended: suspendedRun.revision,
		taskIdByStatus,
	};
}

/** A run in `awaiting_fix` with a task in each status an attempt can leave behind. */
export async function seedAwaitingFixRunWithTasks(
	deps: SeedRunDeps & { publisher: FakePublisher },
	params: { startedAwaitingFixAt: number }
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedClaimedRun({ ...deps, namespaceRequestContext });
	const { taskIdByStatus } = await seedTaskInEachStatusOnRun({ repos, namespaceRequestContext }, seeded);

	const { revisionWhenSuspended } = await transitionRunToAwaitingFix(
		{ context: namespaceRequestContext, repos },
		seeded,
		{
			suspendedAt: params.startedAwaitingFixAt,
			error: { name: "NonDeterminismError", message: "the code called a different task" },
		}
	);

	return { ...seeded, taskIdByStatus, revisionWhenSuspended };
}

/**
 * A run put back to `queued` by recovery after its worker's claim went stale, with the tasks that
 * worker left behind: one each `running`, `awaiting_retry`, `completed` and `failed`.
 */
export async function seedRecoveredRun(deps: SeedRunDeps & { publisher: FakePublisher }) {
	const { repos } = deps;
	const daemonContext = deps.daemonContext ?? daemonContextFactory.build();
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedClaimedRun({ ...deps, namespaceRequestContext });
	const { taskIdByStatus } = await seedTaskInEachStatusOnRun({ repos, namespaceRequestContext }, seeded);

	// -1 makes the claim stale by arithmetic, so recovery takes it back without waiting.
	await recoverOverdueOutboxEntries(
		daemonContext,
		{ repos },
		{
			claimIdleTimeoutMs: -1,
			maxAgeMs: defaultServerRuntimeConfig.daemons.stallAgedOutRuns.maxAgeMs,
			pageSize: 100,
			chunk: { size: 100, maxConcurrency: 10 },
		}
	);
	const recoveredRun = await repos.workflowRun.getById({
		namespaceId: namespaceRequestContext.namespaceId,
		id: seeded.runId,
	});
	if (recoveredRun?.status !== "queued") {
		throw new Error(`Recovery did not put run ${seeded.runId} back to queued`);
	}

	return {
		...seeded,
		revisionWhenRecovered: recoveredRun.revision,
		taskIdByStatus,
	};
}

export async function seedCompletedTask(
	deps: SeedRunDeps & { publisher: FakePublisher },
	overrides?: { output: unknown }
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedRunningTask({ ...deps, namespaceRequestContext });

	const output = overrides ? overrides.output : seededTask.output;

	const taskStateMachine = createTaskStateMachine({ repos });
	const sequence = seeded.latestSequence + 1;
	const taskInfo = await taskStateMachine.transitionState(namespaceRequestContext, {
		id: seeded.taskInfo.id,
		workflowRunId: seeded.runId,
		expectedWorkflowRunRevision: seeded.revisionWhenClaimed,
		sequence,
		attempts: 1,
		state: { status: "completed", output: asOpaquePayload(output), definitionOutputCodecApplied: false },
	});

	return { ...seeded, taskInfo, latestSequence: sequence, taskOutput: output };
}
