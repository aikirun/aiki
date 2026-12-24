import {
	AttributesRejectedError,
	ClientCodecMissingError,
	ClientHasherMissingError,
	CodecDecodeFailedError,
	CodecEncodeFailedError,
	CodecInitFailedError,
	NonDeterminismError,
	WorkflowDefinitionCodecMissingError,
	WorkflowRunFailedError,
	WorkflowRunNotExecutableError,
	WorkflowRunRevisionConflictError,
	WorkflowRunStateUnknownError,
	WorkflowRunSuspendedError,
} from "@aikirun/types/workflow/run";
import { TaskDefinitionOutputCodecMissingError } from "@aikirun/types/workflow/task";

/**
 * True for an error the SDK throws to stop the workflow code and end the execution. It does not
 * report a failure the workflow code can handle.
 */
export function isControlFlowError(err: unknown) {
	return (
		err instanceof WorkflowRunSuspendedError ||
		err instanceof WorkflowRunStateUnknownError ||
		err instanceof WorkflowRunRevisionConflictError ||
		err instanceof WorkflowRunFailedError ||
		err instanceof WorkflowRunNotExecutableError ||
		err instanceof NonDeterminismError ||
		err instanceof AttributesRejectedError ||
		err instanceof ClientCodecMissingError ||
		err instanceof ClientHasherMissingError ||
		err instanceof WorkflowDefinitionCodecMissingError ||
		err instanceof TaskDefinitionOutputCodecMissingError ||
		err instanceof CodecInitFailedError ||
		err instanceof CodecEncodeFailedError ||
		err instanceof CodecDecodeFailedError
	);
}

export type ControlFlowError = typeof isControlFlowError extends (err: unknown) => err is infer Guarded
	? Guarded
	: never;
