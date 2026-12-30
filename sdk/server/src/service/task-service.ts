import { NotFoundError } from "@aikirun/lib/error";
import type { TaskSetStateRequestV1 } from "@aikirun/types/api/task";
import { isTerminalWorkflowRunStatus, type WorkflowRunId } from "@aikirun/types/workflow/run";
import type { TaskId, TaskName, TaskRecord, TaskState } from "@aikirun/types/workflow/task";
import { ulid } from "ulidx";

import { assertIsValidTaskStateTransition } from "./state-machine/task-state-machine";
import { TaskStateConflictError, WorkflowRunTerminatedError } from "../errors";
import type { Repositories, TxRepositories } from "../infra/db/types";
import type { NamespaceRequestContext } from "../middleware/context";

export interface TaskServiceDeps {
	repos: Repositories;
}

export const createTaskService = ({ repos }: TaskServiceDeps) => ({
	async getTaskById(context: NamespaceRequestContext, taskId: string): Promise<TaskRecord> {
		const task = await repos.task.getByIdWithState(context.namespaceId, taskId);
		if (!task) {
			throw new NotFoundError(`Task not found: ${taskId}`);
		}

		return {
			id: task.id,
			name: task.name,
			workflowRunId: task.workflowRunId,
			input: task.input ?? undefined,
			inputHash: task.inputHash,
			options: task.options !== null ? task.options : undefined,
			attempts: task.attempts,
			state: task.state,
		};
	},

	async setTaskState(context: NamespaceRequestContext, request: TaskSetStateRequestV1): Promise<void> {
		await repos.transaction(async (txRepos) => setTaskStateInTx(context, request, txRepos));
		context.logger.debug("Task state set", {
			"aiki.workflowRunId": request.workflowRunId,
			"aiki.taskId": request.id,
			"aiki.state": request.state,
		});
	},
});

export type TaskService = ReturnType<typeof createTaskService>;

async function setTaskStateInTx(
	{ namespaceId }: NamespaceRequestContext,
	request: TaskSetStateRequestV1,
	txRepos: TxRepositories
): Promise<void> {
	const runId = request.workflowRunId as WorkflowRunId;
	const run = await txRepos.workflowRun.getById({ namespaceId, id: runId }, { lock: "share" });
	if (!run) {
		throw new NotFoundError(`Workflow run not found: ${runId}`);
	}
	if (isTerminalWorkflowRunStatus(run.status)) {
		throw new WorkflowRunTerminatedError(runId, run.status);
	}

	const existingTaskRow = await txRepos.task.getById({ id: request.id, workflowRunId: runId });
	if (!existingTaskRow) {
		throw new NotFoundError(`Task not found: ${request.id}`);
	}

	assertIsValidTaskStateTransition(
		runId,
		existingTaskRow.name as TaskName,
		existingTaskRow.id as TaskId,
		existingTaskRow.status,
		request.state.status
	);

	const attempts = existingTaskRow.attempts + 1;

	const state: TaskState =
		request.state.status === "completed"
			? {
					status: "completed",
					output: request.state.output,
					definitionOutputCodecApplied: request.state.definitionOutputCodecApplied ?? false,
				}
			: { status: request.state.status satisfies "failed", error: request.state.error };

	// Only the worker assigns sequences, so a result set from outside it takes the next one after every
	// task transition and child run already at this revision.
	// A worker still executing the run can't write this task again at this revision: its write is guarded
	// by the status and attempts it last saw, and this result changes both. It can write another task's
	// transition or start a child here with a lower sequence; it sent that without knowing about this
	// result, so neither happened first, and either order is right.
	const latestTransitionSequence = await txRepos.workflowRunOrTaskStateTransition.getLatestSequence(
		runId,
		run.revision
	);
	const latestChildRunSequence = await txRepos.workflowRun.getLatestChildRunSequence({
		namespaceId,
		id: runId,
		revision: run.revision,
	});
	const transitionId = ulid();
	await txRepos.workflowRunOrTaskStateTransition.append({
		id: transitionId,
		workflowRunId: runId,
		type: "task",
		taskId: existingTaskRow.id,
		attempt: attempts,
		revision: run.revision,
		sequence: Math.max(latestTransitionSequence ?? 0, latestChildRunSequence ?? 0) + 1,
		state: state,
	});
	const updatedTask = await txRepos.task.update(
		{
			id: existingTaskRow.id,
			workflowRunId: runId,
			status: existingTaskRow.status,
			attempts: existingTaskRow.attempts,
		},
		{
			status: state.status,
			attempts,
			latestStateTransitionId: transitionId,
		}
	);
	if (!updatedTask) {
		throw new TaskStateConflictError(runId, existingTaskRow.id as TaskId, {
			status: existingTaskRow.status,
			attempts: existingTaskRow.attempts,
		});
	}
}
