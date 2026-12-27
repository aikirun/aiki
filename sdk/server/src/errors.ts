import { AikiError } from "@aikirun/lib/error";
import type { AttributeType } from "@aikirun/types/attribute";
import type { ScheduleStatus } from "@aikirun/types/schedule";
import type { WorkflowName, WorkflowVersionId } from "@aikirun/types/workflow";
import type { TerminalWorkflowRunStatus, WorkflowRunId, WorkflowRunStatus } from "@aikirun/types/workflow/run";
import type { TaskId, TaskName, TaskStatus } from "@aikirun/types/workflow/task";

export class WorkflowRunRevisionConflictError extends AikiError {
	override readonly name = "WorkflowRunRevisionConflictError";
	readonly code = "WORKFLOW_RUN_REVISION_CONFLICT";
	readonly status = 409;

	public readonly workflowRunId: WorkflowRunId;
	public readonly expectedRevision: number;

	constructor(workflowRunId: WorkflowRunId, expectedRevision: number) {
		super(`Revision conflict for workflow ${workflowRunId}: expected ${expectedRevision}`);
		this.workflowRunId = workflowRunId;
		this.expectedRevision = expectedRevision;
	}
}

export class InvalidWorkflowRunStateTransitionError extends AikiError {
	override readonly name = "InvalidWorkflowRunStateTransitionError";
	readonly code = "BAD_REQUEST";
	readonly status = 400;

	public readonly workflowRunId: WorkflowRunId;
	public readonly from: WorkflowRunStatus;
	public readonly to: WorkflowRunStatus;
	public readonly reason?: string;

	constructor(workflowRunId: WorkflowRunId, from: WorkflowRunStatus, to: WorkflowRunStatus, reason?: string) {
		const baseMessage = `Cannot transition workflow ${workflowRunId} from ${from} to ${to}`;
		const message = reason ? `${baseMessage} - ${reason}` : baseMessage;
		super(message);
		this.workflowRunId = workflowRunId;
		this.from = from;
		this.to = to;
		this.reason = reason;
	}
}

export class InvalidScheduleStateTransitionError extends AikiError {
	override readonly name = "InvalidScheduleStateTransitionError";
	readonly code = "BAD_REQUEST";
	readonly status = 400;

	public readonly scheduleId: string;
	public readonly from: ScheduleStatus;
	public readonly to: ScheduleStatus;

	constructor(scheduleId: string, from: ScheduleStatus, to: ScheduleStatus) {
		super(`Cannot transition schedule ${scheduleId} from ${from} to ${to}`);
		this.scheduleId = scheduleId;
		this.from = from;
		this.to = to;
	}
}

export class WorkflowRunTerminatedError extends AikiError {
	override readonly name = "WorkflowRunTerminatedError";
	readonly code = "WORKFLOW_RUN_TERMINATED";
	readonly status = 409;

	public readonly workflowRunId: WorkflowRunId;
	public readonly runStatus: TerminalWorkflowRunStatus;

	constructor(workflowRunId: WorkflowRunId, runStatus: TerminalWorkflowRunStatus) {
		super(`Workflow ${workflowRunId} is ${runStatus}; it accepts no further writes`);
		this.workflowRunId = workflowRunId;
		this.runStatus = runStatus;
	}
}

export class InvalidTaskStateTransitionError extends AikiError {
	override readonly name = "InvalidTaskStateTransitionError";
	readonly code = "BAD_REQUEST";
	readonly status = 400;

	public readonly workflowRunId: WorkflowRunId;
	public readonly taskData:
		| { taskId: TaskId; from: TaskStatus; to: TaskStatus }
		| { taskName: TaskName; to: TaskStatus };

	constructor(
		workflowRunId: WorkflowRunId,
		taskData: { taskId: TaskId; from: TaskStatus; to: TaskStatus } | { taskName: TaskName; to: TaskStatus }
	) {
		const message =
			"from" in taskData
				? `Cannot transition task ${taskData.taskId} from ${taskData.from} to ${taskData.to} (workflow ${workflowRunId})`
				: `Cannot create task ${taskData.taskName} directly in ${taskData.to} state (workflow ${workflowRunId})`;
		super(message);
		this.workflowRunId = workflowRunId;
		this.taskData = taskData;
	}
}

export class TaskStateConflictError extends AikiError {
	override readonly name = "TaskStateConflictError";
	readonly code = "TASK_STATE_CONFLICT";
	readonly status = 409;

	public readonly workflowRunId: WorkflowRunId;
	public readonly taskId: TaskId;
	public readonly expectedStatus: TaskStatus;
	public readonly expectedAttempts: number;

	constructor(workflowRunId: WorkflowRunId, taskId: TaskId, expected: { status: TaskStatus; attempts: number }) {
		super(
			`State conflict for task ${taskId}: expected ${expected.status} with attempts ${expected.attempts} (workflow ${workflowRunId})`
		);
		this.workflowRunId = workflowRunId;
		this.taskId = taskId;
		this.expectedStatus = expected.status;
		this.expectedAttempts = expected.attempts;
	}
}

export class ScheduleConflictError extends AikiError {
	override readonly name = "ScheduleConflictError";
	readonly code = "SCHEDULE_CONFLICT";
	readonly status = 409;

	public readonly definitionHash: string;
	public readonly referenceId?: string;

	constructor(params: { definitionHash: string; referenceId?: string }) {
		super(
			`Conflicting schedule already exists (definitionHash ${params.definitionHash}${
				params.referenceId ? `, referenceId ${params.referenceId}` : ""
			})`
		);
		this.definitionHash = params.definitionHash;
		this.referenceId = params.referenceId;
	}
}

export class WorkflowRunReferenceConflictError extends AikiError {
	override readonly name = "WorkflowRunReferenceConflictError";
	readonly code = "WORKFLOW_RUN_REFERENCE_CONFLICT";
	readonly status = 409;

	public readonly workflowName: WorkflowName;
	public readonly workflowVersionId: WorkflowVersionId;
	public readonly referenceId: string;

	constructor(workflowName: WorkflowName, workflowVersionId: WorkflowVersionId, referenceId: string) {
		super(`Workflow ${workflowName}:${workflowVersionId} run already exists with reference: ${referenceId}`);
		this.workflowName = workflowName;
		this.workflowVersionId = workflowVersionId;
		this.referenceId = referenceId;
	}
}

export interface AttributeTypeConflict {
	name: string;
	definedType: AttributeType;
	requestedType: AttributeType;
}

export class AttributeTypeConflictError extends AikiError {
	override readonly name = "AttributeTypeConflictError";
	readonly code = "ATTRIBUTE_TYPE_CONFLICT";
	readonly status = 409;

	public readonly conflicts: AttributeTypeConflict[];

	constructor(conflicts: AttributeTypeConflict[]) {
		const descriptions = conflicts.map(
			({ name, definedType, requestedType }) => `${name} is ${definedType}, not ${requestedType}`
		);
		super(`Attributes already exist with another type: ${descriptions.join("; ")}`);
		this.conflicts = conflicts;
	}
}

export interface AttributeLimitExcess {
	type: AttributeType;
	names: string[];
	remainingCount: number;
	maxCount: number;
}

export class AttributeLimitExceededError extends AikiError {
	override readonly name = "AttributeLimitExceededError";
	readonly code = "ATTRIBUTE_LIMIT_EXCEEDED";
	readonly status = 409;

	public readonly excesses: AttributeLimitExcess[];

	constructor(excesses: AttributeLimitExcess[]) {
		const descriptions = excesses.map(
			({ type, names, remainingCount, maxCount }) =>
				`${names.map((name) => `"${name}"`).join(", ")}: a namespace can have at most ${maxCount} ${type} attributes, including inactive ones, and this one has room for ${remainingCount} more`
		);
		super(`Cannot activate ${descriptions.join("; ")}.`);
		this.excesses = excesses;
	}
}

export class AttributeInUseError extends AikiError {
	override readonly name = "AttributeInUseError";
	readonly code = "ATTRIBUTE_IN_USE";
	readonly status = 409;

	public readonly attributeName: string;

	constructor(attributeName: string) {
		super(`Attribute cannot be deleted while workflow runs have it: ${attributeName}`);
		this.attributeName = attributeName;
	}
}

export type AttributeRejection =
	| { reason: "not_found"; name: string }
	| { reason: "inactive"; name: string }
	| { reason: "wrong_type"; name: string; definedType: AttributeType; valueType: string }
	| { reason: "string_too_long"; name: string; length: number; maxLength: number }
	| { reason: "string_contains_nul"; name: string }
	| { reason: "repeated"; name: string }
	| { reason: "too_many_in_request"; count: number; maxCount: number };

export class AttributesRejectedError extends AikiError {
	override readonly name = "AttributesRejectedError";
	readonly code = "ATTRIBUTES_REJECTED";
	readonly status = 400;

	public readonly rejections: AttributeRejection[];

	constructor(rejections: AttributeRejection[]) {
		super(`Attributes were rejected: ${rejections.map(describeAttributeRejection).join("; ")}`);
		this.rejections = rejections;
	}
}

function describeAttributeRejection(rejection: AttributeRejection): string {
	switch (rejection.reason) {
		case "not_found":
			return `${rejection.name} does not exist`;
		case "inactive":
			return `${rejection.name} is inactive`;
		case "wrong_type":
			return `${rejection.name} is ${rejection.definedType}, but its value is ${rejection.valueType}`;
		case "string_too_long":
			return `${rejection.name} is ${rejection.length} characters long, the maximum is ${rejection.maxLength}`;
		case "string_contains_nul":
			return `${rejection.name} contains a NUL character`;
		case "repeated":
			return `${rejection.name} is given more than once`;
		case "too_many_in_request":
			return `${rejection.count} were given, the maximum is ${rejection.maxCount}`;
		default:
			return rejection satisfies never;
	}
}
