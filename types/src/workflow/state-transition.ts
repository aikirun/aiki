import type { WorkflowRunState } from "./run";
import type { TaskState } from "./task";

export interface WorkflowRunStateTransition {
	id: string;
	createdAt: number;
	type: "workflow_run";
	attempt: number;
	revision: number;
	state: WorkflowRunState;
}

export interface TaskStateTransition {
	id: string;
	createdAt: number;
	type: "task";
	attempt: number;
	revision: number;
	sequence: number;
	taskId: string;
	taskState: TaskState;
}
