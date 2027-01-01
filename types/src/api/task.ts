import type { OptionalProp } from "@aikirun/lib/object";

import type { OpaquePayload } from "../payload";
import type {
	TaskInfo,
	TaskRecord,
	TaskStartOptions,
	TaskStateAwaitingRetry,
	TaskStateCompleted,
	TaskStateFailed,
} from "../workflow/task";

export interface TaskApi {
	getByIdV1: (_: TaskGetByIdRequestV1) => Promise<TaskGetByIdResponseV1>;
	transitionStateV1: (_: TaskTransitionStateRequestV1) => Promise<TaskTransitionStateResponseV1>;
	setStateV1: (_: TaskSetStateRequestV1) => Promise<void>;
}

export interface TaskGetByIdRequestV1 {
	id: string;
}

export interface TaskGetByIdResponseV1 {
	task: TaskRecord;
}

export interface TransitionTaskStateBase {
	workflowRunId: string;
	expectedWorkflowRunRevision: number;
	/**
	 * Orders the task transitions a worker makes while it executes a run: each request carries a
	 * number larger than every task transition request the worker sent before it in that execution.
	 */
	sequence: number;
}

export interface TransitionTaskStateToRunningCreate extends TransitionTaskStateBase {
	type: "create";
	taskName: string;
	options?: TaskStartOptions;
	input?: OpaquePayload;
	inputHash: string;
	/**
	 * Monotonic call order of `Task.start` within the workflow run, used to replay repeated
	 * same-name, same-input tasks in invocation order. Optional for backwards compatibility with
	 * older workers.
	 */
	callOrdinal?: number;
}

export interface TransitionTaskStateToRunningRetry extends TransitionTaskStateBase {
	type: "retry";
	id: string;
	attempts: number;
}

export type TransitionTaskStateToRunning = TransitionTaskStateToRunningCreate | TransitionTaskStateToRunningRetry;

export type TaskStateCompletedRequest = OptionalProp<TaskStateCompleted, "definitionOutputCodecApplied">;

export interface TransitionTaskStateToCompleted extends TransitionTaskStateBase {
	id: string;
	attempts: number;
	state: TaskStateCompletedRequest;
}

export interface TransitionTaskStateToFailed extends TransitionTaskStateBase {
	id: string;
	attempts: number;
	state: TaskStateFailed;
}

export interface TransitionTaskStateToAwaitingRetry extends TransitionTaskStateBase {
	id: string;
	attempts: number;
	state: TaskStateAwaitingRetryRequest;
}

export type TaskStateAwaitingRetryRequest = Omit<TaskStateAwaitingRetry, "nextAttemptAt"> & {
	nextAttemptInMs: number;
};

export type TaskTransitionStateRequestV1 =
	| TransitionTaskStateToRunning
	| TransitionTaskStateToCompleted
	| TransitionTaskStateToFailed
	| TransitionTaskStateToAwaitingRetry;

export interface TaskTransitionStateResponseV1 {
	taskInfo: TaskInfo;
}

export interface TaskSetStateRequestV1 {
	id: string;
	workflowRunId: string;
	state: TaskStateCompletedRequest | TaskStateFailed;
}
