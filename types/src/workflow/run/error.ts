import type { UnconsumedManifestEntries } from "./replay-manifest";
import type { WorkflowRunId, WorkflowRunStatus } from "./run";
import type { TaskName } from "../task";
import type { WorkflowName, WorkflowVersionId } from "../workflow";

export class WorkflowRunNotExecutableError extends Error {
	public override readonly name = "WorkflowRunNotExecutableError";
	public readonly id: WorkflowRunId;
	public readonly status: WorkflowRunStatus;

	constructor(id: WorkflowRunId, status: WorkflowRunStatus) {
		super(`Workflow ${id} is not executable while ${status}`);
		this.id = id;
		this.status = status;
	}
}

export class WorkflowRunSuspendedError extends Error {
	public override readonly name = "WorkflowRunSuspendedError";
	public readonly id: WorkflowRunId;

	constructor(id: WorkflowRunId) {
		super(`Workflow ${id} is suspended`);
		this.id = id;
	}
}

export class WorkflowRunFailedError extends Error {
	public override readonly name = "WorkflowRunFailedError";
	public readonly id: WorkflowRunId;
	public readonly attempts: number;
	public readonly reason?: string;

	constructor(id: WorkflowRunId, attempts: number, reason?: string) {
		const message = reason
			? `Workflow ${id} failed after ${attempts} attempt(s): ${reason}`
			: `Workflow ${id} failed after ${attempts} attempt(s)`;
		super(message);
		this.id = id;
		this.attempts = attempts;
		this.reason = reason;
	}
}

export class WorkflowRunRevisionConflictError extends Error {
	public override readonly name = "WorkflowRunRevisionConflictError";
	public readonly id: WorkflowRunId;

	constructor(id: WorkflowRunId) {
		super(`Conflict while trying to update Workflow run ${id}`);
		this.id = id;
	}
}

/**
 * A request the run's execution made got no definite answer, so the execution cannot tell what
 * the server recorded. The run is left for recovery, which replays it from what the server has.
 */
export class WorkflowRunStateUnknownError extends Error {
	public override readonly name = "WorkflowRunStateUnknownError";
	public readonly id: WorkflowRunId;

	constructor(id: WorkflowRunId, cause: unknown) {
		super(`The state of workflow run ${id} is unknown`, { cause });
		this.id = id;
	}
}

export class NonDeterminismError extends Error {
	public override readonly name = "NonDeterminismError";
	public readonly id: WorkflowRunId;
	public readonly attempts: number;
	public readonly unconsumedManifestEntries: UnconsumedManifestEntries;

	constructor(id: WorkflowRunId, attempts: number, unconsumedManifestEntries: UnconsumedManifestEntries) {
		super(`Replay divergence for Workflow run ${id}`);
		this.id = id;
		this.attempts = attempts;
		this.unconsumedManifestEntries = unconsumedManifestEntries;
	}
}

export class ClientCodecMissingError extends Error {
	public override readonly name = "ClientCodecMissingError";
	public readonly id: WorkflowRunId;

	constructor(id: WorkflowRunId) {
		super(`Workflow ${id} expects a client codec, but none present`);
		this.id = id;
	}
}

/**
 * A codec encrypts, but the client has no hasher. Without one, Aiki would store a plain SHA-256 hash
 * of each input, and a guessable input can be found from its hash.
 *
 * `neededBy` names what needs the hasher:
 * - `client`: the client's codec encrypts. Creating the client throws.
 * - `workflow`: the workflow's input codec encrypts. Starting the workflow or activating a schedule
 *   for it throws. Starting it as a child workflow stops the parent run, which waits until a worker
 *   whose client has a hasher picks it up.
 * - `task`: the task's input codec encrypts. Starting the task stops the run in the same way.
 */
export class ClientHasherMissingError extends Error {
	public override readonly name = "ClientHasherMissingError";
	public readonly neededBy:
		| { type: "client" }
		| { type: "workflow"; name: WorkflowName; versionId: WorkflowVersionId }
		| { type: "task"; name: TaskName };

	constructor(
		neededBy:
			| { type: "client" }
			| { type: "workflow"; name: WorkflowName; versionId: WorkflowVersionId }
			| { type: "task"; name: TaskName }
	) {
		super(
			neededBy.type === "client"
				? "The client's codec encrypts, but the client has no hasher"
				: neededBy.type === "workflow"
					? `The input codec of workflow "${neededBy.name}:${neededBy.versionId}" encrypts, but the client has no hasher`
					: `The input codec of task "${neededBy.name}" encrypts, but the client has no hasher`
		);
		this.neededBy = neededBy;
	}
}

/**
 * A stored run declares that the workflow definition's codec was applied to its input or
 * output, but the definition has no codec for that slot.
 */
export class WorkflowDefinitionCodecMissingError extends Error {
	public override readonly name = "WorkflowDefinitionCodecMissingError";
	public readonly id: WorkflowRunId;
	public readonly slot: "input" | "output";

	constructor(id: WorkflowRunId, slot: "input" | "output") {
		super(`Workflow ${id} expects a workflow definition ${slot} codec, but none present`);
		this.id = id;
		this.slot = slot;
	}
}

/**
 * A codec factory threw while creating a codec. The factory's error is the `cause`.
 * In a workflow, this error ends the execution even when the workflow code catches it, and the run
 * is left for a worker whose codec can be created.
 */
export class CodecInitFailedError extends Error {
	public override readonly name = "CodecInitFailedError";

	constructor(cause: unknown) {
		super("Codec failed to initialize", { cause });
	}
}

/**
 * A codec (client or definition) threw while encoding a payload. The codec's error is the `cause`.
 * In a workflow, this error ends the execution even when the workflow code catches it, and the run
 * is left for a worker whose codec can encode the payload.
 */
export class CodecEncodeFailedError extends Error {
	public override readonly name = "CodecEncodeFailedError";

	constructor(cause: unknown) {
		super("Codec failed to encode a payload", { cause });
	}
}

/**
 * A codec (client or definition) threw while decoding a payload. The codec's error is the `cause`.
 * In a workflow, this error ends the execution even when the workflow code catches it, and the run
 * is left for a worker whose codec can decode the payload.
 */
export class CodecDecodeFailedError extends Error {
	public override readonly name = "CodecDecodeFailedError";

	constructor(cause: unknown) {
		super("Codec failed to decode a payload", { cause });
	}
}

/**
 * Indicates that a child start asked to skip the client codec while its parent run already applied one.
 * Children of an encoded parent must keep the same declaration.
 */
export class ChildWorkflowRunClientCodecSkippedError extends Error {
	public override readonly name = "ChildWorkflowRunClientCodecSkippedError";
	public readonly parentRunId: WorkflowRunId;
	public readonly childWorkflowName: WorkflowName;
	public readonly childWorkflowVersionId: WorkflowVersionId;

	constructor(parentRunId: WorkflowRunId, childWorkflowName: WorkflowName, childWorkflowVersionId: WorkflowVersionId) {
		super(
			`Child workflow ${childWorkflowName}:${childWorkflowVersionId} cannot skip the client codec when parent run ${parentRunId} applied it`
		);
		this.parentRunId = parentRunId;
		this.childWorkflowName = childWorkflowName;
		this.childWorkflowVersionId = childWorkflowVersionId;
	}
}

/** The server rejected the attributes a workflow was started with. The `cause` says why. */
export class AttributesRejectedError extends Error {
	public override readonly name = "AttributesRejectedError";
	public readonly workflowName: WorkflowName;
	public readonly workflowVersionId: WorkflowVersionId;

	constructor(workflowName: WorkflowName, workflowVersionId: WorkflowVersionId, cause: unknown) {
		super(`Attributes for workflow ${workflowName}:${workflowVersionId} were rejected`, { cause });
		this.workflowName = workflowName;
		this.workflowVersionId = workflowVersionId;
	}
}

/**
 * A task handler used the workflow run: it started a task or a child workflow, slept, or waited
 * for an event or a child workflow. Only the workflow handler can do these. The task and the run
 * fail, and the task is not retried.
 */
export class WorkflowRunUsedInTaskHandlerError extends Error {
	public override readonly name = "WorkflowRunUsedInTaskHandlerError";
	public readonly id: WorkflowRunId;
	public readonly taskName: TaskName;

	constructor(id: WorkflowRunId, taskName: TaskName) {
		super(`Task ${taskName} cannot use workflow run ${id} inside its handler`);
		this.id = id;
		this.taskName = taskName;
	}
}
