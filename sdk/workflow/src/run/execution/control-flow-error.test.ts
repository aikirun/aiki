import type { WorkflowName, WorkflowVersionId } from "@aikirun/types/workflow";
import type { WorkflowRunId } from "@aikirun/types/workflow/run";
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
import type { TaskId, TaskName } from "@aikirun/types/workflow/task";
import { TaskDefinitionOutputCodecMissingError, TaskFailedError } from "@aikirun/types/workflow/task";
import { describe, expect, test } from "vitest";

import { type ControlFlowError, isControlFlowError } from "./control-flow-error";

describe("isControlFlowError", () => {
	const runId = "run-1" as WorkflowRunId;
	const controlFlowErrors: { [Member in ControlFlowError as Member["name"]]: Member } = {
		WorkflowRunSuspendedError: new WorkflowRunSuspendedError(runId),
		WorkflowRunStateUnknownError: new WorkflowRunStateUnknownError(runId, new Error("fetch failed")),
		WorkflowRunRevisionConflictError: new WorkflowRunRevisionConflictError(runId),
		WorkflowRunFailedError: new WorkflowRunFailedError(runId, 1),
		WorkflowRunNotExecutableError: new WorkflowRunNotExecutableError(runId, "paused"),
		NonDeterminismError: new NonDeterminismError(runId, 1, { taskIds: [], childWorkflowRunIds: [], sleepIds: [] }),
		AttributesRejectedError: new AttributesRejectedError(
			"child-workflow" as WorkflowName,
			"1.0.0" as WorkflowVersionId,
			new Error("customer is inactive")
		),
		ClientCodecMissingError: new ClientCodecMissingError(runId),
		ClientHasherMissingError: new ClientHasherMissingError({ type: "task", name: "charge-card" as TaskName }),
		WorkflowDefinitionCodecMissingError: new WorkflowDefinitionCodecMissingError(runId, "input"),
		TaskDefinitionOutputCodecMissingError: new TaskDefinitionOutputCodecMissingError("task-1" as TaskId),
		CodecInitFailedError: new CodecInitFailedError(new Error("No keyring available")),
		CodecEncodeFailedError: new CodecEncodeFailedError(new Error("Key 2025-06 not found")),
		CodecDecodeFailedError: new CodecDecodeFailedError(new Error("No codec named aes-v1")),
	};

	for (const [name, error] of Object.entries(controlFlowErrors)) {
		test(`is true for ${name}`, () => {
			expect(isControlFlowError(error)).toBe(true);
		});
	}

	test("is false for TaskFailedError", () => {
		expect(isControlFlowError(new TaskFailedError("task-1" as TaskId, 1, "declined"))).toBe(false);
	});

	test("is false for a plain Error", () => {
		expect(isControlFlowError(new Error("boom"))).toBe(false);
	});
});
