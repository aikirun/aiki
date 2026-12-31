import { NotFoundError, ValidationError } from "@aikirun/lib/error";
import { getRetryDelayUpperBoundMs } from "@aikirun/lib/retry";
import { MAX_TIMESTAMP_MS, type TimestampMs } from "@aikirun/lib/timestamp";
import type { TaskTransitionStateRequestV1 } from "@aikirun/types/api/task";
import type { WorkflowRunId } from "@aikirun/types/workflow/run";
import type {
	TaskId,
	TaskInfo,
	TaskName,
	TaskState,
	TaskStateDiscarded,
	TaskStateFailed,
	TaskStateRunning,
	TaskStatus,
} from "@aikirun/types/workflow/task";
import { ulid } from "ulidx";

import {
	InvalidTaskStateTransitionError,
	TaskStateConflictError,
	WorkflowRunRevisionConflictError,
} from "../../errors";
import type { Repositories, TxRepositories } from "../../infra/db/types";
import type { NamespaceRequestContext } from "../../middleware/context";

const validTaskStatusTransitions: Record<TaskStatus, ReadonlySet<TaskStatus>> = {
	running: new Set(["running", "awaiting_retry", "completed", "failed"]),
	awaiting_retry: new Set(["running"]),
	completed: new Set([]),
	failed: new Set([]),
	discarded: new Set([]),
};

export function assertIsValidTaskStateTransition(
	runId: WorkflowRunId,
	taskName: TaskName,
	taskId: TaskId,
	from: TaskStatus | undefined,
	to: TaskStatus
) {
	if (!from) {
		if (to !== "running") {
			throw new InvalidTaskStateTransitionError(runId, { taskName, to });
		}
		return;
	}

	const allowedDestinations = validTaskStatusTransitions[from];
	if (!allowedDestinations.has(to)) {
		throw new InvalidTaskStateTransitionError(runId, { taskId, from, to });
	}
}

export interface TaskStateMachineDeps {
	repos: Repositories;
}

export const createTaskStateMachine = ({ repos }: TaskStateMachineDeps) => ({
	async transitionState(
		context: NamespaceRequestContext,
		request: TaskTransitionStateRequestV1,
		txRepos?: TxRepositories
	): Promise<TaskInfo> {
		if (txRepos) {
			return transitionStateInTx(context, request, txRepos);
		} else {
			return repos.transaction(async (transactionRepos) => transitionStateInTx(context, request, transactionRepos));
		}
	},
});

export type TaskStateMachine = ReturnType<typeof createTaskStateMachine>;

async function transitionStateInTx(
	{ namespaceId, logger }: NamespaceRequestContext,
	request: TaskTransitionStateRequestV1,
	txRepos: TxRepositories
): Promise<TaskInfo> {
	const runId = request.workflowRunId as WorkflowRunId;
	const isCreateWithoutCallOrdinal =
		"type" in request && request.type === "create" && request.callOrdinal === undefined;
	// Serialize omitted-callOrdinal creates on the run so fallback ordinal assignment cannot collide under concurrency.
	const run = await txRepos.workflowRun.getById(
		{ namespaceId, id: runId },
		{ lock: isCreateWithoutCallOrdinal ? "no key update" : "share" }
	);
	if (!run) {
		throw new NotFoundError(`Workflow run not found: ${runId}`);
	}

	const { expectedWorkflowRunRevision } = request;
	if (run.revision !== expectedWorkflowRunRevision) {
		throw new WorkflowRunRevisionConflictError(runId, expectedWorkflowRunRevision);
	}

	if ("type" in request && request.type === "create") {
		const inputHash = request.inputHash;
		const taskName = request.taskName as TaskName;
		const taskId = ulid() as TaskId;
		const stateTransitionId = ulid();
		const attempts = 1;

		const retry = request.options?.retry;
		if (retry) {
			const firstRetryDelayMs = getRetryDelayUpperBoundMs(attempts, retry);
			if (firstRetryDelayMs !== undefined && Date.now() + firstRetryDelayMs > MAX_TIMESTAMP_MS) {
				throw new ValidationError("The retry delay is too long: the first retry would be after the year 9999");
			}
		}

		const taskState: TaskStateRunning = {
			status: "running",
		};

		assertIsValidTaskStateTransition(runId, taskName, taskId, undefined, taskState.status);

		let callOrdinal: number | null;
		if (request.callOrdinal !== undefined) {
			callOrdinal = request.callOrdinal;
		} else {
			// Tasks are ordered by call_ordinal ASC NULLS FIRST, id ASC. If a newer SDK already recorded a numbered
			// task on this run and an older SDK later creates one without callOrdinal (mixed-version fleet or rollback),
			// storing NULL would sort it ahead of the numbered tasks and scramble replay order.
			const maxCallOrdinal = await txRepos.task.getMaxCallOrdinal(runId);
			callOrdinal = maxCallOrdinal === null ? null : maxCallOrdinal + 1;
		}

		await txRepos.task.create({
			id: taskId,
			name: taskName,
			workflowRunId: runId,
			status: taskState.status,
			attempts,
			callOrdinal,
			input: request.input,
			inputHash,
			options: request.options,
			latestStateTransitionId: stateTransitionId,
		});
		await txRepos.workflowRunOrTaskStateTransition.append({
			id: stateTransitionId,
			workflowRunId: runId,
			type: "task",
			taskId,
			attempt: attempts,
			revision: run.revision,
			taskSequence: request.sequence,
			state: taskState,
		});

		logger.debug("Created new task", {
			"aiki.runId": runId,
			"aiki.taskId": taskId,
			"aiki.taskState": taskState,
		});

		return { id: taskId, name: taskName, state: taskState, inputHash, options: request.options, attempts };
	}

	const taskId = request.id as TaskId;
	const existingTask = await txRepos.task.getById({ id: taskId, workflowRunId: runId });
	if (!existingTask) {
		throw new NotFoundError(`Task not found: ${taskId}`);
	}

	const inputHash = existingTask.inputHash;
	const taskName = existingTask.name as TaskName;

	let taskState: Exclude<TaskState, TaskStateDiscarded>;
	if ("type" in request) {
		request.type satisfies "retry";
		taskState = { status: "running" };
	} else {
		const requestTaskState = request.state;
		taskState =
			requestTaskState.status === "completed"
				? {
						status: requestTaskState.status,
						output: requestTaskState.output,
						definitionOutputCodecApplied: requestTaskState.definitionOutputCodecApplied ?? false,
					}
				: requestTaskState.status === "awaiting_retry"
					? {
							status: requestTaskState.status,
							error: requestTaskState.error,
							nextAttemptAt: Date.now() + requestTaskState.nextAttemptInMs,
						}
					: (requestTaskState satisfies TaskStateFailed);
	}

	if (taskState.status === "awaiting_retry" && taskState.nextAttemptAt > MAX_TIMESTAMP_MS) {
		throw new ValidationError("The retry delay is too long: the next attempt would be after the year 9999");
	}

	assertIsValidTaskStateTransition(runId, taskName, taskId, existingTask.status, taskState.status);

	const attempts = request.attempts;

	const stateTransitionId = ulid();
	await txRepos.workflowRunOrTaskStateTransition.append({
		id: stateTransitionId,
		workflowRunId: runId,
		type: "task",
		taskId,
		attempt: attempts,
		revision: run.revision,
		taskSequence: request.sequence,
		state: taskState,
	});

	const updatedTask = await txRepos.task.update(
		{ id: taskId, workflowRunId: runId, status: existingTask.status, attempts: existingTask.attempts },
		{
			status: taskState.status,
			attempts,
			latestStateTransitionId: stateTransitionId,
			nextAttemptAt: taskState.status === "awaiting_retry" ? (taskState.nextAttemptAt as TimestampMs) : null,
		}
	);
	if (!updatedTask) {
		throw new TaskStateConflictError(runId, taskId, {
			status: existingTask.status,
			attempts: existingTask.attempts,
		});
	}

	logger.debug("Transitioning task state", {
		"aiki.runId": runId,
		"aiki.taskId": taskId,
		"aiki.taskState": taskState,
	});

	return {
		id: taskId,
		name: taskName,
		state: taskState,
		inputHash,
		options: existingTask.options ?? undefined,
		attempts,
	};
}
