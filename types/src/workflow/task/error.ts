import type { TaskId } from "./task";

export class TaskFailedError extends Error {
	public override readonly name = "TaskFailedError";
	public readonly taskId: TaskId;
	public readonly attempts: number;
	public readonly reason: string;

	constructor(taskId: TaskId, attempts: number, reason: string) {
		super(`Task ${taskId} failed after ${attempts} attempts. Reason: ${reason}`);
		this.taskId = taskId;
		this.attempts = attempts;
		this.reason = reason;
	}
}

/**
 * A stored task record declares that a definition output codec was applied, but the task has no
 * output codec.
 */
export class TaskDefinitionOutputCodecMissingError extends Error {
	public override readonly name = "TaskDefinitionOutputCodecMissingError";
	public readonly taskId: TaskId;

	constructor(taskId: TaskId) {
		super(`Task ${taskId} expects a definition output codec, but none present`);
		this.taskId = taskId;
	}
}
