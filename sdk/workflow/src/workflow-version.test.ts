import { asConfigProvider } from "@aikirun/lib/config";
import { hashInput } from "@aikirun/lib/crypto";
import { getCompositeId } from "@aikirun/lib/id";
import { withFakeClient } from "@aikirun/testing/client";
import {
	baseWorkflowRunRecordFactory,
	childWorkflowRunInfoFactory,
	pausedWorkflowRunRecordFactory,
	runningWorkflowRunRecordFactory,
	workflowRunStateByStatus,
} from "@aikirun/testing/data-factory/workflow/run";
import { runningTaskInfoFactory } from "@aikirun/testing/data-factory/workflow/task";
import { asOpaquePayload } from "@aikirun/testing/payload";
import type { Client } from "@aikirun/types/client";
import { INTERNAL } from "@aikirun/types/symbols";
import { SchemaValidationError } from "@aikirun/types/validator";
import type { WorkflowName, WorkflowVersionId } from "@aikirun/types/workflow";
import type { WorkflowRunId, WorkflowRunRecord } from "@aikirun/types/workflow/run";
import {
	AttributesRejectedError,
	ClientCodecMissingError,
	ClientHasherMissingError,
	CodecDecodeFailedError,
	CodecEncodeFailedError,
	CodecInitFailedError,
	NonDeterminismError,
	WORKFLOW_RUN_STATUSES,
	WorkflowDefinitionCodecMissingError,
	WorkflowRunFailedError,
	WorkflowRunNotExecutableError,
	WorkflowRunRevisionConflictError,
	WorkflowRunStateUnknownError,
	WorkflowRunSuspendedError,
} from "@aikirun/types/workflow/run";
import { TaskDefinitionOutputCodecMissingError, type TaskId, type TaskName } from "@aikirun/types/workflow/task";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { describe, expect, test, vi } from "vitest";

import { attributes } from "./attributes";
import type { WorkflowRun } from "./run";
import type { WorkflowDefinitionCodec } from "./run/codec";
import type { ControlFlowError } from "./run/execution/control-flow-error";
import { createReplayManifest } from "./run/execution/replay/manifest";
import { createTaskCallOrderTracker } from "./run/execution/task-call-order";
import { taskExecutionTracker } from "./run/execution/task-execution-tracker";
import { workflowRunHandle } from "./run/handle/workflow-run";
import { task } from "./task";
import { workflow } from "./workflow";

function createTestWorkflowRun(
	client: Client,
	record: WorkflowRunRecord,
	options: { definitionCodec?: WorkflowDefinitionCodec } = {}
): WorkflowRun<null, Record<string, never>> {
	const handle = workflowRunHandle(client, record, options);
	return {
		id: record.id as WorkflowRunId,
		name: record.name as WorkflowName,
		versionId: record.versionId as WorkflowVersionId,
		options: record.options ?? {},
		logger: client.logger,
		sleep: () => {
			throw new Error("sleep is not used in these unit tests");
		},
		events: {},
		context: null,
		[INTERNAL]: {
			handle,
			replayManifest: createReplayManifest(record),
			claimTaskCallOrder: createTaskCallOrderTracker(record.nextTaskCallOrdinal ?? 0),
			createTaskExecutionTracker: taskExecutionTracker(handle, client.logger).create,
			configProvider: asConfigProvider(() => ({ claimRefreshIntervalMs: 30_000, maxInlineWaitMs: 10 })),
			hasher: hashInput,
			createContext: () => null,
		},
	};
}

describe("workflow version execution", () => {
	describe("retry strategy precedence", () => {
		test("uses the run's persisted strategy over the workflow definition strategy", () =>
			withFakeClient(async (client) => {
				const workflowVersion = workflow({ name: "error-workflow" }).v("1.0.0", {
					async handler() {
						throw new Error("boom");
					},
					retry: { type: "fixed", maxAttempts: 5, delayMs: 1 },
				});
				const runRecord = runningWorkflowRunRecordFactory.build({ options: { retry: { type: "never" } } });
				const run = createTestWorkflowRun(client, runRecord);

				client.api.workflowRun.transitionStateV1
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "running" },
							expectedRevision: runRecord.revision,
						},
						{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
					)
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: {
								status: "failed",
								cause: "self",
								error: expect.objectContaining({ message: "boom", name: "Error" }),
							},
							expectedRevision: runRecord.revision,
						},
						{
							revision: runRecord.revision,
							state: { status: "failed", cause: "self", error: { name: "Error", message: "boom" } },
							attempts: runRecord.attempts,
						}
					);

				await expect(workflowVersion[INTERNAL].handler(run)).rejects.toBeInstanceOf(WorkflowRunFailedError);
			}));

		test("falls back to the workflow definition retry strategy when the run has none", () =>
			withFakeClient(async (client) => {
				const workflowVersion = workflow({ name: "error-workflow" }).v("1.0.0", {
					async handler() {
						throw new Error("boom");
					},
					retry: { type: "fixed", maxAttempts: 5, delayMs: 1 },
				});
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				client.api.workflowRun.transitionStateV1
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "running" },
							expectedRevision: runRecord.revision,
						},
						{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
					)
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: {
								status: "awaiting_retry",
								cause: "self",
								nextAttemptInMs: 1,
								error: expect.objectContaining({ message: "boom", name: "Error" }),
							},
							expectedRevision: runRecord.revision,
						},
						{
							revision: runRecord.revision,
							state: {
								status: "awaiting_retry",
								cause: "self",
								nextAttemptAt: 0,
								error: { name: "Error", message: "boom" },
							},
							attempts: runRecord.attempts,
						}
					);

				await expect(workflowVersion[INTERNAL].handler(run)).rejects.toBeInstanceOf(WorkflowRunSuspendedError);
			}));

		test("falls back to no retries when neither the run nor the workflow defines a strategy", () =>
			withFakeClient(async (client) => {
				const workflowVersion = workflow({ name: "error-workflow" }).v("1.0.0", {
					async handler() {
						throw new Error("boom");
					},
				});
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				client.api.workflowRun.transitionStateV1
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "running" },
							expectedRevision: runRecord.revision,
						},
						{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
					)
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: {
								status: "failed",
								cause: "self",
								error: expect.objectContaining({ message: "boom", name: "Error" }),
							},
							expectedRevision: runRecord.revision,
						},
						{
							revision: runRecord.revision,
							state: { status: "failed", cause: "self", error: { name: "Error", message: "boom" } },
							attempts: runRecord.attempts,
						}
					);

				await expect(workflowVersion[INTERNAL].handler(run)).rejects.toBeInstanceOf(WorkflowRunFailedError);
			}));
	});

	describe("successful execution", () => {
		for (const status of ["queued", "running"] as const) {
			test(`completes the run and persists the handler output when the run is ${status}`, () =>
				withFakeClient(async (client) => {
					const workflowVersion = workflow({ name: "completing-workflow" }).v("1.0.0", {
						async handler() {
							return "done";
						},
					});
					const runRecord = { ...baseWorkflowRunRecordFactory.build(), state: workflowRunStateByStatus[status] };
					const run = createTestWorkflowRun(client, runRecord);

					client.api.workflowRun.transitionStateV1
						.once(
							{
								type: "optimistic",
								id: runRecord.id,
								state: { status: "running" },
								expectedRevision: runRecord.revision,
							},
							{ revision: runRecord.revision, state: { status: "running" }, attempts: runRecord.attempts }
						)
						.once(
							{
								type: "optimistic",
								id: runRecord.id,
								state: { status: "completed", output: asOpaquePayload("done"), definitionOutputCodecApplied: false },
								expectedRevision: runRecord.revision,
							},
							{
								revision: runRecord.revision,
								state: { status: "completed", output: asOpaquePayload("done"), definitionOutputCodecApplied: false },
								attempts: runRecord.attempts,
							}
						);

					expect(await workflowVersion[INTERNAL].handler(run)).toBeUndefined();
				}));
		}

		test("encodes the handler output with the run's codec before persisting it", () =>
			withFakeClient(async (client) => {
				const encodedOutput = asOpaquePayload({ encoded: true });
				client[INTERNAL].codec = {
					encode: async (payload) => {
						expect(payload).toBe("done");
						return encodedOutput;
					},
					decode: async (payload) => payload,
				};
				const workflowVersion = workflow({ name: "completing-workflow" }).v("1.0.0", {
					async handler() {
						return "done";
					},
				});
				const runRecord = {
					...baseWorkflowRunRecordFactory.build({ clientCodecApplied: true }),
					state: workflowRunStateByStatus.running,
				};
				const run = createTestWorkflowRun(client, runRecord);

				client.api.workflowRun.transitionStateV1
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "running" },
							expectedRevision: runRecord.revision,
						},
						{ revision: runRecord.revision, state: { status: "running" }, attempts: runRecord.attempts }
					)
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "completed", output: encodedOutput, definitionOutputCodecApplied: false },
							expectedRevision: runRecord.revision,
						},
						{
							revision: runRecord.revision,
							state: { status: "completed", output: encodedOutput, definitionOutputCodecApplied: false },
							attempts: runRecord.attempts,
						}
					);

				expect(await workflowVersion[INTERNAL].handler(run)).toBeUndefined();
			}));

		test("encodes the handler output with the definition output codec, not the input codec", () =>
			withFakeClient(async (client) => {
				const encodedOutput = asOpaquePayload({ output: "done" });
				const workflowVersion = workflow({ name: "completing-workflow" }).v("1.0.0", {
					async handler() {
						return "done";
					},
				});
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord, {
					definitionCodec: {
						input: {
							encode: async (payload) => ({ input: payload }),
							decode: async (payload) => payload,
						},
						output: {
							encode: async (payload) => {
								expect(payload).toBe("done");
								return encodedOutput;
							},
							decode: async (payload) => payload,
						},
					},
				});

				client.api.workflowRun.transitionStateV1
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "running" },
							expectedRevision: runRecord.revision,
						},
						{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
					)
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "completed", output: encodedOutput, definitionOutputCodecApplied: true },
							expectedRevision: runRecord.revision,
						},
						{
							revision: runRecord.revision,
							state: { status: "completed", output: encodedOutput, definitionOutputCodecApplied: true },
							attempts: runRecord.attempts,
						}
					);

				expect(await workflowVersion[INTERNAL].handler(run)).toBeUndefined();
			}));

		test("encodes the handler output through the definition output codec then the client codec", () =>
			withFakeClient(async (client) => {
				const encodedOutput = asOpaquePayload({ client: { def: "done" } });
				client[INTERNAL].codec = {
					encode: async (payload) => {
						expect(payload).toEqual({ def: "done" });
						return { client: payload };
					},
					decode: async (payload) => payload,
				};
				const workflowVersion = workflow({ name: "completing-workflow" }).v("1.0.0", {
					async handler() {
						return "done";
					},
				});
				const runRecord = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });
				const run = createTestWorkflowRun(client, runRecord, {
					definitionCodec: {
						input: {
							encode: async (payload) => ({ input: payload }),
							decode: async (payload) => payload,
						},
						output: {
							encode: async (payload) => {
								expect(payload).toBe("done");
								return { def: "done" };
							},
							decode: async (payload) => payload,
						},
					},
				});

				client.api.workflowRun.transitionStateV1
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "running" },
							expectedRevision: runRecord.revision,
						},
						{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
					)
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "completed", output: encodedOutput, definitionOutputCodecApplied: true },
							expectedRevision: runRecord.revision,
						},
						{
							revision: runRecord.revision,
							state: { status: "completed", output: encodedOutput, definitionOutputCodecApplied: true },
							attempts: runRecord.attempts,
						}
					);

				expect(await workflowVersion[INTERNAL].handler(run)).toBeUndefined();
			}));

		test("reports a failure to encode the handler output as CodecEncodeFailedError, caused by the codec's error", () =>
			withFakeClient(async (client) => {
				const encodeError = new Error("cannot encode output");
				const workflowVersion = workflow({ name: "completing-workflow" }).v("1.0.0", {
					async handler() {
						return "done";
					},
				});
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord, {
					definitionCodec: {
						output: {
							encode: async () => {
								throw encodeError;
							},
							decode: async (payload) => payload,
						},
					},
				});

				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: runRecord.id,
						state: { status: "running" },
						expectedRevision: runRecord.revision,
					},
					{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
				);

				const completing = workflowVersion[INTERNAL].handler(run);
				await expect(completing).rejects.toThrow(CodecEncodeFailedError);
				await expect(completing).rejects.toMatchObject({ cause: encodeError });
			}));

		test("persists the schema-parsed value when an output schema is provided", () =>
			withFakeClient(async (client) => {
				const toUpperCase: StandardSchemaV1<string> = {
					"~standard": {
						version: 1,
						vendor: "test",
						validate: (value) => ({ value: String(value).toUpperCase() }),
					},
				};
				const workflowVersion = workflow({ name: "validated-output-workflow" }).v("1.0.0", {
					async handler() {
						return "done";
					},
					schema: { output: toUpperCase },
				});
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				client.api.workflowRun.transitionStateV1
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "running" },
							expectedRevision: runRecord.revision,
						},
						{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
					)
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "completed", output: asOpaquePayload("DONE"), definitionOutputCodecApplied: false },
							expectedRevision: runRecord.revision,
						},
						{
							revision: runRecord.revision,
							state: { status: "completed", output: asOpaquePayload("DONE"), definitionOutputCodecApplied: false },
							attempts: runRecord.attempts,
						}
					);

				expect(await workflowVersion[INTERNAL].handler(run)).toBeUndefined();
			}));

		test("fails without retrying when the output schema rejects, even with a retry strategy", () =>
			withFakeClient(async (client) => {
				const alwaysInvalid: StandardSchemaV1<string> = {
					"~standard": {
						version: 1,
						vendor: "test",
						validate: () => ({ issues: [{ message: "invalid output" }] }),
					},
				};
				const workflowVersion = workflow({ name: "invalid-output-workflow" }).v("1.0.0", {
					async handler() {
						return "done";
					},
					schema: { output: alwaysInvalid },
					retry: { type: "fixed", maxAttempts: 5, delayMs: 1 },
				});
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				client.api.workflowRun.transitionStateV1
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "running" },
							expectedRevision: runRecord.revision,
						},
						{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
					)
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: {
								status: "failed",
								cause: "self",
								error: expect.objectContaining({ name: "SchemaValidationError" }),
							},
							expectedRevision: runRecord.revision,
						},
						{
							revision: runRecord.revision,
							state: {
								status: "failed",
								cause: "self",
								error: { name: "SchemaValidationError", message: JSON.stringify([{ message: "invalid output" }]) },
							},
							attempts: runRecord.attempts,
						}
					);

				await expect(workflowVersion[INTERNAL].handler(run)).rejects.toBeInstanceOf(WorkflowRunFailedError);
			}));

		test("persists the handler output as JSON, turning a date into its ISO string", () =>
			withFakeClient(async (client) => {
				const storedOutput = asOpaquePayload({ shippedAt: "1970-01-01T00:00:00.000Z" });
				const workflowVersion = workflow({ name: "completing-workflow" }).v("1.0.0", {
					async handler() {
						// The type says string but it really is a date
						return { shippedAt: new Date(0) as unknown as string };
					},
				});
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				client.api.workflowRun.transitionStateV1
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "running" },
							expectedRevision: runRecord.revision,
						},
						{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
					)
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "completed", output: storedOutput, definitionOutputCodecApplied: false },
							expectedRevision: runRecord.revision,
						},
						{
							revision: runRecord.revision,
							state: { status: "completed", output: storedOutput, definitionOutputCodecApplied: false },
							attempts: runRecord.attempts,
						}
					);

				expect(await workflowVersion[INTERNAL].handler(run)).toBeUndefined();
			}));

		test("fails without retrying when the handler output cannot be stored as JSON, even with a retry strategy", () =>
			withFakeClient(async (client) => {
				const workflowVersion = workflow({ name: "counting-workflow" }).v("1.0.0", {
					async handler() {
						// The type says number but it really is a bigint
						return 12n as unknown as number;
					},
					retry: { type: "fixed", maxAttempts: 5, delayMs: 1 },
				});
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				client.api.workflowRun.transitionStateV1
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "running" },
							expectedRevision: runRecord.revision,
						},
						{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
					)
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "failed", cause: "self", error: expect.objectContaining({ name: "TypeError" }) },
							expectedRevision: runRecord.revision,
						},
						{
							revision: runRecord.revision,
							state: {
								status: "failed",
								cause: "self",
								error: { name: "TypeError", message: "cannot serialize a bigint" },
							},
							attempts: runRecord.attempts,
						}
					);

				await expect(workflowVersion[INTERNAL].handler(run)).rejects.toBeInstanceOf(WorkflowRunFailedError);
			}));
	});

	describe("task failures", () => {
		test("fails with cause 'task' when retries are exhausted", () =>
			withFakeClient(async (client) => {
				const chargeCard = task({
					name: "charge-card",
					handler: async () => {
						throw new Error("declined");
					},
				});
				const workflowVersion = workflow({ name: "task-failing-workflow" }).v("1.0.0", {
					async handler(run) {
						await chargeCard.start(run);
					},
					retry: { type: "never" },
				});
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				const runningTaskInfo = runningTaskInfoFactory.build({ name: chargeCard.name });
				const inputHash = hashInput(undefined);

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: undefined,
							inputHash,
							taskName: chargeCard.name,
							options: {},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							callOrdinal: 0,
							sequence: 1,
						},
						{ taskInfo: runningTaskInfo }
					)
					.once(
						{
							id: runningTaskInfo.id,
							attempts: 1,
							state: {
								status: "failed",
								error: expect.objectContaining({ message: "declined" }),
							},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: runningTaskInfo }
					);

				client.api.workflowRun.transitionStateV1
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "running" },
							expectedRevision: runRecord.revision,
						},
						{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
					)
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "failed", cause: "task", taskId: runningTaskInfo.id },
							expectedRevision: runRecord.revision,
						},
						{
							revision: runRecord.revision,
							state: { status: "failed", cause: "task", taskId: runningTaskInfo.id },
							attempts: runRecord.attempts,
						}
					);

				await expect(workflowVersion[INTERNAL].handler(run)).rejects.toBeInstanceOf(WorkflowRunFailedError);
			}));

		test("awaits retry with cause 'task' when retries remain", () =>
			withFakeClient(async (client) => {
				const chargeCard = task({
					name: "charge-card",
					handler: async () => {
						throw new Error("declined");
					},
				});
				const workflowVersion = workflow({ name: "task-retrying-workflow" }).v("1.0.0", {
					async handler(run) {
						await chargeCard.start(run);
					},
					retry: { type: "fixed", maxAttempts: 5, delayMs: 1 },
				});
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				const runningTaskInfo = runningTaskInfoFactory.build({ name: chargeCard.name });
				const inputHash = hashInput(undefined);

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: undefined,
							inputHash,
							taskName: chargeCard.name,
							options: {},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							callOrdinal: 0,
							sequence: 1,
						},
						{ taskInfo: runningTaskInfo }
					)
					.once(
						{
							id: runningTaskInfo.id,
							attempts: 1,
							state: {
								status: "failed",
								error: expect.objectContaining({ message: "declined" }),
							},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: runningTaskInfo }
					);

				client.api.workflowRun.transitionStateV1
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "running" },
							expectedRevision: runRecord.revision,
						},
						{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
					)
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "awaiting_retry", cause: "task", nextAttemptInMs: 1, taskId: runningTaskInfo.id },
							expectedRevision: runRecord.revision,
						},
						{
							revision: runRecord.revision,
							state: { status: "awaiting_retry", cause: "task", nextAttemptAt: 0, taskId: runningTaskInfo.id },
							attempts: runRecord.attempts,
						}
					);

				await expect(workflowVersion[INTERNAL].handler(run)).rejects.toBeInstanceOf(WorkflowRunSuspendedError);
			}));
	});

	describe("a retry the server does not accept", () => {
		test("fails the run with the handler's error when the server rejects the retry as invalid", () =>
			withFakeClient(async (client) => {
				const workflowVersion = workflow({ name: "error-workflow" }).v("1.0.0", {
					async handler() {
						throw new Error("boom");
					},
					retry: { type: "fixed", maxAttempts: 5, delayMs: 1 },
				});
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				client.api.workflowRun.transitionStateV1
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "running" },
							expectedRevision: runRecord.revision,
						},
						{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
					)
					.rejectsOnce(
						{
							type: "optimistic",
							id: runRecord.id,
							state: {
								status: "awaiting_retry",
								cause: "self",
								nextAttemptInMs: 1,
								error: expect.objectContaining({ message: "boom", name: "Error" }),
							},
							expectedRevision: runRecord.revision,
						},
						{ code: "BAD_REQUEST", status: 400 }
					)
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: {
								status: "failed",
								cause: "self",
								error: expect.objectContaining({ message: "boom", name: "Error" }),
							},
							expectedRevision: runRecord.revision,
						},
						{
							revision: runRecord.revision,
							state: { status: "failed", cause: "self", error: { name: "Error", message: "boom" } },
							attempts: runRecord.attempts,
						}
					);

				await expect(workflowVersion[INTERNAL].handler(run)).rejects.toBeInstanceOf(WorkflowRunFailedError);
			}));

		test("reports the run's state as unknown when the retry gets no response", () =>
			withFakeClient(async (client) => {
				const workflowVersion = workflow({ name: "error-workflow" }).v("1.0.0", {
					async handler() {
						throw new Error("boom");
					},
					retry: { type: "fixed", maxAttempts: 5, delayMs: 1 },
				});
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				client.api.workflowRun.transitionStateV1
					.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "running" },
							expectedRevision: runRecord.revision,
						},
						{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
					)
					.rejectsOnce(
						{
							type: "optimistic",
							id: runRecord.id,
							state: {
								status: "awaiting_retry",
								cause: "self",
								nextAttemptInMs: 1,
								error: expect.objectContaining({ message: "boom", name: "Error" }),
							},
							expectedRevision: runRecord.revision,
						},
						new Error("fetch failed")
					);

				await expect(workflowVersion[INTERNAL].handler(run)).rejects.toBeInstanceOf(WorkflowRunStateUnknownError);
			}));
	});

	describe("control-flow errors propagate unchanged", () => {
		const createControlFlowErrorByName: {
			[Member in ControlFlowError as Member["name"]]: (id: WorkflowRunId, attempts: number) => Member;
		} = {
			WorkflowRunSuspendedError: (id) => new WorkflowRunSuspendedError(id),
			WorkflowRunNotExecutableError: (id) => new WorkflowRunNotExecutableError(id, "paused"),
			WorkflowRunFailedError: (id, attempts) => new WorkflowRunFailedError(id, attempts),
			WorkflowRunRevisionConflictError: (id) => new WorkflowRunRevisionConflictError(id),
			WorkflowRunStateUnknownError: (id) => new WorkflowRunStateUnknownError(id, new Error("fetch failed")),
			NonDeterminismError: (id, attempts) => new NonDeterminismError(id, attempts, "divergence"),
			AttributesRejectedError: () =>
				new AttributesRejectedError(
					"child-workflow" as WorkflowName,
					"1.0.0" as WorkflowVersionId,
					new Error("customer is inactive")
				),
			ClientCodecMissingError: (id) => new ClientCodecMissingError(id),
			ClientHasherMissingError: () => new ClientHasherMissingError({ type: "task", name: "charge-card" as TaskName }),
			WorkflowDefinitionCodecMissingError: (id) => new WorkflowDefinitionCodecMissingError(id, "input"),
			TaskDefinitionOutputCodecMissingError: () => new TaskDefinitionOutputCodecMissingError("task-1" as TaskId),
			CodecInitFailedError: () => new CodecInitFailedError(new Error("No keyring available")),
			CodecEncodeFailedError: () => new CodecEncodeFailedError(new Error("Key 2025-06 not found")),
			CodecDecodeFailedError: () => new CodecDecodeFailedError(new Error("No codec named aes-v1")),
		};

		for (const [name, createControlFlowError] of Object.entries(createControlFlowErrorByName)) {
			test(`rethrows ${name} as-is without an additional state transition`, () =>
				withFakeClient(async (client) => {
					const runRecord = runningWorkflowRunRecordFactory.build();
					const thrownError = createControlFlowError(runRecord.id as WorkflowRunId, runRecord.attempts);
					const workflowVersion = workflow({ name: "control-flow-workflow" }).v("1.0.0", {
						async handler() {
							throw thrownError;
						},
						retry: { type: "fixed", maxAttempts: 5, delayMs: 1 },
					});
					const run = createTestWorkflowRun(client, runRecord);

					client.api.workflowRun.transitionStateV1.once(
						{
							type: "optimistic",
							id: runRecord.id,
							state: { status: "running" },
							expectedRevision: runRecord.revision,
						},
						{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
					);

					await expect(workflowVersion[INTERNAL].handler(run)).rejects.toBe(thrownError);
				}));
		}
	});

	describe("a workflow handler that catches a suspension", () => {
		test("does not complete the run when the handler returns a value", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				const suspension = new WorkflowRunSuspendedError(runRecord.id as WorkflowRunId);
				const workflowVersion = workflow({ name: "swallowing-workflow" }).v("1.0.0", {
					async handler(run) {
						try {
							await run[INTERNAL].handle[INTERNAL].executeIfAllowed(() => Promise.reject(suspension));
						} catch {}
						return "carried on";
					},
				});
				const run = createTestWorkflowRun(client, runRecord);

				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: runRecord.id,
						state: { status: "running" },
						expectedRevision: runRecord.revision,
					},
					{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
				);

				await expect(workflowVersion[INTERNAL].handler(run)).rejects.toBe(suspension);
			}));

		test("does not fail the run when the handler throws another error", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				const suspension = new WorkflowRunSuspendedError(runRecord.id as WorkflowRunId);
				const workflowVersion = workflow({ name: "swallowing-workflow" }).v("1.0.0", {
					async handler(run) {
						try {
							await run[INTERNAL].handle[INTERNAL].executeIfAllowed(() => Promise.reject(suspension));
						} catch {
							throw new Error("thrown after the catch");
						}
					},
				});
				const run = createTestWorkflowRun(client, runRecord);

				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: runRecord.id,
						state: { status: "running" },
						expectedRevision: runRecord.revision,
					},
					{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
				);

				await expect(workflowVersion[INTERNAL].handler(run)).rejects.toBe(suspension);
			}));
	});

	describe("execution guard", () => {
		for (const status of WORKFLOW_RUN_STATUSES) {
			if (status === "queued" || status === "running") {
				continue;
			}

			test(`throws WorkflowRunNotExecutableError and performs no transition when the run is ${status}`, () =>
				withFakeClient(async (client) => {
					const workflowVersion = workflow({ name: "guarded-workflow" }).v("1.0.0", {
						async handler() {
							return "should not run";
						},
					});
					const runRecord = { ...baseWorkflowRunRecordFactory.build(), state: workflowRunStateByStatus[status] };
					const run = createTestWorkflowRun(client, runRecord);

					await expect(workflowVersion[INTERNAL].handler(run)).rejects.toBeInstanceOf(WorkflowRunNotExecutableError);
				}));
		}
	});
});

describe("creating a workflow run", () => {
	describe("start", () => {
		test("creates the run with the given input and returns a handle to it", () =>
			withFakeClient(async (client) => {
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return `Hello ${name}`;
					},
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("world");

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: asOpaquePayload("world"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						options: {},
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.start(client, "world");

				expect(handle.run.id).toBe(newRunRecord.id);
			}));

		test("encodes the input with the client's codec and declares it applied", () =>
			withFakeClient(async (client) => {
				const encodedInput = asOpaquePayload({ encoded: true });
				client[INTERNAL].codec = {
					encode: async (payload) => {
						expect(payload).toBe("world");
						return encodedInput;
					},
					decode: async (payload) => payload,
				};
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return `Hello ${name}`;
					},
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("world");

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: encodedInput,
						clientHasherApplied: false,
						clientCodecApplied: true,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						options: {},
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.start(client, "world");

				expect(handle.run.id).toBe(newRunRecord.id);
			}));

		test("hashes the input with the client's hasher and declares it applied", () =>
			withFakeClient(async (client) => {
				client[INTERNAL].hasher = {
					hash: async (input) => {
						expect(input).toBe("world");
						return { value: "client-hash" };
					},
					for: async () => null,
				};
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return `Hello ${name}`;
					},
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: asOpaquePayload("world"),
						clientHasherApplied: true,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: "client-hash" },
						options: {},
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.start(client, "world");

				expect(handle.run.id).toBe(newRunRecord.id);
			}));

		test("hashes the input with the client's hasher when its hash method is not async", () =>
			withFakeClient(async (client) => {
				client[INTERNAL].hasher = {
					hash: () => ({ value: "client-hash" }),
					for: () => null,
				};
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return `Hello ${name}`;
					},
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: asOpaquePayload("world"),
						clientHasherApplied: true,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: "client-hash" },
						options: {},
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.start(client, "world");

				expect(handle.run.id).toBe(newRunRecord.id);
			}));

		test("declares the client's hasher not applied when it returns the plain hash", () =>
			withFakeClient(async (client) => {
				const inputHash = { value: hashInput("world"), nextValues: ["client-hash"] };
				client[INTERNAL].hasher = { hash: async () => inputHash, for: async () => null };
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: asOpaquePayload("world"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash,
						options: {},
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.start(client, "world");

				expect(handle.run.id).toBe(newRunRecord.id);
			}));

		test("forwards the schema-parsed value to createV1 when an input schema is provided", () =>
			withFakeClient(async (client) => {
				const toUpperCase: StandardSchemaV1<string> = {
					"~standard": {
						version: 1,
						vendor: "test",
						validate: (value) => ({ value: String(value).toUpperCase() }),
					},
				};
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
					schema: { input: toUpperCase },
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("WORLD");

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: asOpaquePayload("WORLD"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						options: {},
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.start(client, "world");

				expect(handle.run.id).toBe(newRunRecord.id);
			}));

		test("throws SchemaValidationError and does not create a run when the input schema rejects", () =>
			withFakeClient(async (client) => {
				const alwaysInvalid: StandardSchemaV1<string> = {
					"~standard": {
						version: 1,
						vendor: "test",
						validate: () => ({ issues: [{ message: "invalid input" }] }),
					},
				};
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
					schema: { input: alwaysInvalid },
				});

				await expect(workflowVersion.start(client, "world")).rejects.toBeInstanceOf(SchemaValidationError);
			}));

		test("logs only each issue's message and path when the input schema rejects", () =>
			withFakeClient(async (client) => {
				const rejectsEmail: StandardSchemaV1<string> = {
					"~standard": {
						version: 1,
						vendor: "test",
						validate: () => ({
							issues: [
								{
									message: "Invalid email",
									input: "jane.doe@example",
									path: [{ key: "email", input: "jane.doe@example" }],
								},
							],
						}),
					},
				};
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, email: string) {
						return email;
					},
					schema: { input: rejectsEmail },
				});
				const errorLog = vi.spyOn(client.logger, "error");

				await expect(workflowVersion.start(client, "jane.doe@example")).rejects.toBeInstanceOf(SchemaValidationError);

				expect(errorLog.mock.calls).toEqual([
					["Invalid workflow data", { "aiki.issues": [{ message: "Invalid email", path: ["email"] }] }],
				]);
			}));

		test("throws ClientHasherMissingError and does not create a run when the input codec encrypts and the client has no hasher", () =>
			withFakeClient(async (client) => {
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
					codec: {
						input: Object.assign(
							() => ({
								encode: async () => ({ encrypted: "ciphertext" }),
								decode: async () => "world",
							}),
							{ encrypts: true as const }
						),
					},
				});

				const starting = workflowVersion.start(client, "world");
				await expect(starting).rejects.toBeInstanceOf(ClientHasherMissingError);
				await expect(starting).rejects.toMatchObject({
					neededBy: { type: "workflow", name: "greet", versionId: "1.0.0" },
				});
			}));

		test("starts the run when the input codec encrypts and the client has a hasher", () =>
			withFakeClient(async (client) => {
				client[INTERNAL].hasher = { hash: async () => ({ value: "client-hash" }), for: async () => null };
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
					codec: {
						input: Object.assign(
							() => ({
								encode: async () => ({ encrypted: "ciphertext" }),
								decode: async () => "world",
							}),
							{ encrypts: true as const }
						),
					},
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: asOpaquePayload({ encrypted: "ciphertext" }),
						clientHasherApplied: true,
						clientCodecApplied: false,
						definitionInputCodecApplied: true,
						inputHash: { value: "client-hash" },
						options: {},
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.start(client, "world");

				expect(handle.run.id).toBe(newRunRecord.id);
			}));

		test("passes the definition retry strategy as start options", () =>
			withFakeClient(async (client) => {
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
					retry: { type: "fixed", maxAttempts: 3, delayMs: 100 },
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("world");

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: asOpaquePayload("world"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						options: { retry: { type: "fixed", maxAttempts: 3, delayMs: 100 } },
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.start(client, "world");

				expect(handle.run.id).toBe(newRunRecord.id);
			}));

		test("returns a handle whose wait decodes the completed output with the definition codec", () =>
			withFakeClient(async (client) => {
				const storedOutput = asOpaquePayload({ def: "done" });
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
					codec: {
						output: () => ({
							encode: async (payload) => {
								expect(payload).toBe("done");
								return { def: "done" };
							},
							decode: async (payload) => {
								expect(payload).toEqual(storedOutput);
								return "done";
							},
						}),
					},
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("world");

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: asOpaquePayload("world"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						options: {},
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.start(client, "world");

				client.api.workflowRun.hasTerminatedV1.once({ id: newRunRecord.id }, { terminated: true });
				client.api.workflowRun.getByIdV1.once(
					{ id: newRunRecord.id },
					{
						run: {
							...baseWorkflowRunRecordFactory.build({ id: newRunRecord.id }),
							state: { status: "completed", output: storedOutput, definitionOutputCodecApplied: true },
						},
					}
				);

				expect(await handle.wait()).toEqual({
					success: true,
					state: { status: "completed", output: "done" },
				});
			}));
	});

	describe("with", () => {
		test("sends the attributes of several groups beside the options, even when two groups set the same attribute", () =>
			withFakeClient(async (client) => {
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return `Hello ${name}`;
					},
				});
				const sharedAttributes = attributes({ customer: "string", region: "string" });
				const orderAttributes = attributes({ customer: "string", reviewed: "boolean" });
				const newRunRecord = runningWorkflowRunRecordFactory.build();

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: asOpaquePayload("world"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: hashInput("world") },
						attributes: [
							{ name: "customer", value: "abc" },
							{ name: "customer", value: "xyz" },
							{ name: "reviewed", value: false },
						],
						options: { priority: 3 },
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				await workflowVersion
					.with("priority", 3)
					.with("attributes", [
						sharedAttributes.from({ customer: "abc" }),
						orderAttributes.from({ customer: "xyz", reviewed: false }),
					])
					.start(client, "world");
			}));

		test("overrides the definition start options", () =>
			withFakeClient(async (client) => {
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
					retry: { type: "fixed", maxAttempts: 3, delayMs: 100 },
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("world");

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: asOpaquePayload("world"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						options: { retry: { type: "never" } },
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.with("retry", { type: "never" }).start(client, "world");

				expect(handle.run.id).toBe(newRunRecord.id);
			}));

		test("merges overrides with the definition start options", () =>
			withFakeClient(async (client) => {
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
					retry: { type: "fixed", maxAttempts: 3, delayMs: 100 },
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("world");

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: asOpaquePayload("world"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						options: { retry: { type: "fixed", maxAttempts: 3, delayMs: 100 }, pool: "eu-west" },
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.with("pool", "eu-west").start(client, "world");

				expect(handle.run.id).toBe(newRunRecord.id);
			}));

		test("passes the priority option to the run creation", () =>
			withFakeClient(async (client) => {
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("world");

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: asOpaquePayload("world"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						options: { priority: 2 },
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.with("priority", 2).start(client, "world");

				expect(handle.run.id).toBe(newRunRecord.id);
			}));

		test("skips the client codec when clientCodecPolicy is skip, and still hashes", () =>
			withFakeClient(async (client) => {
				client[INTERNAL].codec = {
					encode: async () => {
						throw new Error("codec must not run");
					},
					decode: async (payload) => payload,
				};
				client[INTERNAL].hasher = {
					hash: async (input) => {
						expect(input).toBe("world");
						return { value: "client-hash" };
					},
					for: async () => null,
				};
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: asOpaquePayload("world"),
						clientHasherApplied: true,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: "client-hash" },
						options: { clientCodecPolicy: "skip" },
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.with("clientCodecPolicy", "skip").start(client, "world");

				expect(handle.run.id).toBe(newRunRecord.id);
			}));

		test("applies the client codec when clientCodecPolicy is apply", () =>
			withFakeClient(async (client) => {
				const encodedInput = asOpaquePayload({ encoded: true });
				client[INTERNAL].codec = {
					encode: async (payload) => {
						expect(payload).toBe("world");
						return encodedInput;
					},
					decode: async (payload) => payload,
				};
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("world");

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: encodedInput,
						clientHasherApplied: false,
						clientCodecApplied: true,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						options: { clientCodecPolicy: "apply" },
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.with("clientCodecPolicy", "apply").start(client, "world");

				expect(handle.run.id).toBe(newRunRecord.id);
			}));

		test("encodes the input with the definition codec when no client codec is set", () =>
			withFakeClient(async (client) => {
				const encodedInput = asOpaquePayload({ def: "world" });
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
					codec: {
						input: () => ({
							encode: async (payload) => {
								expect(payload).toBe("world");
								return encodedInput;
							},
							decode: async (payload) => payload,
						}),
					},
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("world");

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: encodedInput,
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: true,
						inputHash: { value: inputHash },
						options: {},
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.start(client, "world");

				expect(handle.run.id).toBe(newRunRecord.id);
			}));

		test("reports a failure to create the definition input codec as CodecInitFailedError, caused by the factory's error", () =>
			withFakeClient(async (client) => {
				const codecError = new Error("No keyring available");
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
					codec: {
						input: () => {
							throw codecError;
						},
					},
				});

				const starting = workflowVersion.start(client, "world");
				await expect(starting).rejects.toThrow(CodecInitFailedError);
				await expect(starting).rejects.toMatchObject({ cause: codecError });
			}));

		test("reports a failure to create the definition output codec as CodecInitFailedError, caused by the factory's error", () =>
			withFakeClient(async (client) => {
				const codecError = new Error("No keyring available");
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
					codec: {
						output: () => {
							throw codecError;
						},
					},
				});

				const starting = workflowVersion.start(client, "world");
				await expect(starting).rejects.toThrow(CodecInitFailedError);
				await expect(starting).rejects.toMatchObject({ cause: codecError });
			}));

		test("reports a failure to encode the input with the definition codec as CodecEncodeFailedError, caused by the codec's error", () =>
			withFakeClient(async (client) => {
				const encodeError = new Error("cannot encode");
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
					codec: {
						input: () => ({
							encode: async () => {
								throw encodeError;
							},
							decode: async (payload) => payload,
						}),
					},
				});

				const starting = workflowVersion.start(client, "world");
				await expect(starting).rejects.toThrow(CodecEncodeFailedError);
				await expect(starting).rejects.toMatchObject({ cause: encodeError });
			}));

		test("encodes through the definition codec then the client codec", () =>
			withFakeClient(async (client) => {
				const encodedInput = asOpaquePayload({ client: { def: "world" } });
				client[INTERNAL].codec = {
					encode: async (payload) => {
						expect(payload).toEqual({ def: "world" });
						return { client: payload };
					},
					decode: async (payload) => payload,
				};
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
					codec: {
						input: () => ({
							encode: async (payload) => {
								expect(payload).toBe("world");
								return { def: "world" };
							},
							decode: async (payload) => payload,
						}),
					},
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("world");

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: encodedInput,
						clientHasherApplied: false,
						clientCodecApplied: true,
						definitionInputCodecApplied: true,
						inputHash: { value: inputHash },
						options: {},
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.start(client, "world");

				expect(handle.run.id).toBe(newRunRecord.id);
			}));

		test("still applies the definition codec when clientCodecPolicy is skip", () =>
			withFakeClient(async (client) => {
				const encodedInput = asOpaquePayload({ def: "world" });
				client[INTERNAL].codec = {
					encode: async () => {
						throw new Error("client codec must not run");
					},
					decode: async (payload) => payload,
				};
				const workflowVersion = workflow({ name: "greet" }).v("1.0.0", {
					async handler(_run, name: string) {
						return name;
					},
					codec: {
						input: () => ({
							encode: async (payload) => {
								expect(payload).toBe("world");
								return encodedInput;
							},
							decode: async (payload) => payload,
						}),
					},
				});
				const newRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("world");

				client.api.workflowRun.createV1.once(
					{
						name: "greet",
						versionId: "1.0.0",
						input: encodedInput,
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: true,
						inputHash: { value: inputHash },
						options: { clientCodecPolicy: "skip" },
					},
					{ id: newRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: newRunRecord.id }, { run: newRunRecord });

				const handle = await workflowVersion.with("clientCodecPolicy", "skip").start(client, "world");

				expect(handle.run.id).toBe(newRunRecord.id);
			}));
	});

	describe("startAsChild", () => {
		test("sends the attributes it is given beside the options", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build();
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const childRunRecord = runningWorkflowRunRecordFactory.build();

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("payload"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: hashInput("payload") },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						attributes: [{ name: "customer", value: "abc" }],
						options: {},
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				await childWorkflow
					.with("attributes", attributes({ customer: "string" }).from({ customer: "abc" }))
					.startAsChild(parentRun, "payload");
			}));

		test("numbers the child start after the task transitions the parent sent before it", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build();
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const childRunRecord = runningWorkflowRunRecordFactory.build();
				const reserveSeatCreateRequest = {
					type: "create",
					taskName: "reserve-seat",
					options: {},
					inputHash: "seat-hash",
				} as const;

				client.api.task.transitionStateV1.once(
					{
						...reserveSeatCreateRequest,
						workflowRunId: parentRunRecord.id,
						expectedWorkflowRunRevision: parentRunRecord.revision,
						sequence: 1,
					},
					{ taskInfo: runningTaskInfoFactory.build() }
				);
				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("payload"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: hashInput("payload") },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 2 },
						options: {},
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				await parentRun[INTERNAL].handle[INTERNAL].transitionTaskState(reserveSeatCreateRequest);
				const childHandle = await childWorkflow.startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(childRunRecord.id);
			}));

		test("ends the parent's execution without failing it when the child's attributes are rejected", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build();
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const serverError = Object.assign(new Error("Attributes were rejected: customer is inactive"), {
					code: "ATTRIBUTES_REJECTED",
					status: 400,
				});

				client.api.workflowRun.createV1.rejectsOnce(
					expect.objectContaining({ attributes: [{ name: "customer", value: "abc" }] }),
					serverError
				);

				await expect(
					childWorkflow
						.with("attributes", attributes({ customer: "string" }).from({ customer: "abc" }))
						.startAsChild(parentRun, "payload")
				).rejects.toMatchObject({
					name: "AttributesRejectedError",
					workflowName: "child-workflow",
					workflowVersionId: "1.0.0",
					cause: serverError,
				});

				expect(() => parentRun[INTERNAL].handle[INTERNAL].assertExecutionAllowed()).toThrow(AttributesRejectedError);
			}));

		test("creates a child run linked to the parent and returns a handle to it", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build();
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const childRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("payload");

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("payload"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: {},
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				const childHandle = await childWorkflow.startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(childRunRecord.id);
			}));

		test("throws ClientHasherMissingError and does not create the child run when its input codec encrypts and the client has no hasher", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
					codec: {
						input: Object.assign(
							() => ({
								encode: async () => ({ encrypted: "ciphertext" }),
								decode: async () => "payload",
							}),
							{ encrypts: true as const }
						),
					},
				});
				const parentRun = createTestWorkflowRun(client, runningWorkflowRunRecordFactory.build());

				const starting = childWorkflow.startAsChild(parentRun, "payload");
				await expect(starting).rejects.toBeInstanceOf(ClientHasherMissingError);
				await expect(starting).rejects.toMatchObject({
					neededBy: { type: "workflow", name: "child-workflow", versionId: "1.0.0" },
				});
			}));

		test("creates the child run when its input codec encrypts and the client has a hasher, even if the parent run's own input hash is the plain one", () =>
			withFakeClient(async (client) => {
				client[INTERNAL].hasher = { hash: async () => ({ value: "client-hash" }), for: async () => null };
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
					codec: {
						input: Object.assign(
							() => ({
								encode: async () => ({ encrypted: "ciphertext" }),
								decode: async () => "payload",
							}),
							{ encrypts: true as const }
						),
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({ clientHasherApplied: false });
				// createTestWorkflowRun gives the run the plain hasher, the one a run with clientHasherApplied false uses
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const childRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("payload");

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload({ encrypted: "ciphertext" }),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: true,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: {},
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				const childHandle = await childWorkflow.startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(childRunRecord.id);
			}));

		test("returns a handle whose wait decodes the completed output with the definition codec", () =>
			withFakeClient(async (client) => {
				const storedOutput = asOpaquePayload({ def: "done" });
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
					codec: {
						output: () => ({
							encode: async (payload) => {
								expect(payload).toBe("done");
								return { def: "done" };
							},
							decode: async (payload) => {
								expect(payload).toEqual(storedOutput);
								return "done";
							},
						}),
					},
				});
				const childRunRecord = runningWorkflowRunRecordFactory.build();
				const parentRunRecord = runningWorkflowRunRecordFactory.build({
					terminalChildWorkflowRunSignals: {
						[childRunRecord.id]: {
							state: { status: "completed", output: storedOutput, definitionOutputCodecApplied: true },
						},
					},
				});
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const inputHash = hashInput("payload");

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("payload"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: {},
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				const childHandle = await childWorkflow.startAsChild(parentRun, "payload");

				expect(await childHandle.wait()).toEqual({
					success: true,
					state: { status: "completed", output: "done" },
				});
			}));

		test("encodes the child input with the parent's client codec and inherits the parent's declaration", () =>
			withFakeClient(async (client) => {
				const encodedInput = asOpaquePayload({ encoded: true });
				client[INTERNAL].codec = {
					encode: async (payload) => {
						expect(payload).toBe("payload");
						return encodedInput;
					},
					decode: async (payload) => payload,
				};
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const childRunRecord = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });
				const inputHash = hashInput("payload");

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: encodedInput,
						clientHasherApplied: false,
						clientCodecApplied: true,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: {},
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				const childHandle = await childWorkflow.startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(childRunRecord.id);
			}));

		test("encodes the child input through the definition codec then the client codec", () =>
			withFakeClient(async (client) => {
				const encodedInput = asOpaquePayload({ client: { def: "payload" } });
				client[INTERNAL].codec = {
					encode: async (payload) => {
						expect(payload).toEqual({ def: "payload" });
						return { client: payload };
					},
					decode: async (payload) => payload,
				};
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
					codec: {
						input: () => ({
							encode: async (payload) => {
								expect(payload).toBe("payload");
								return { def: "payload" };
							},
							decode: async (payload) => payload,
						}),
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const childRunRecord = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });
				const inputHash = hashInput("payload");

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: encodedInput,
						clientHasherApplied: false,
						clientCodecApplied: true,
						definitionInputCodecApplied: true,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: {},
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				const childHandle = await childWorkflow.startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(childRunRecord.id);
			}));

		test("reports a failure to encode the child input as CodecEncodeFailedError, caused by the codec's error", () =>
			withFakeClient(async (client) => {
				const encodeError = new Error("cannot encode");
				client[INTERNAL].codec = {
					encode: async () => {
						throw encodeError;
					},
					decode: async (payload) => payload,
				};
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });
				const parentRun = createTestWorkflowRun(client, parentRunRecord);

				const starting = childWorkflow.startAsChild(parentRun, "payload");
				await expect(starting).rejects.toThrow(CodecEncodeFailedError);
				await expect(starting).rejects.toMatchObject({ cause: encodeError });
			}));

		test("reports a failure to create the child's definition codec as CodecInitFailedError, caused by the factory's error", () =>
			withFakeClient(async (client) => {
				const codecError = new Error("No keyring available");
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
					codec: {
						input: () => {
							throw codecError;
						},
					},
				});
				const parentRun = createTestWorkflowRun(client, runningWorkflowRunRecordFactory.build());

				const starting = childWorkflow.startAsChild(parentRun, "payload");
				await expect(starting).rejects.toThrow(CodecInitFailedError);
				await expect(starting).rejects.toMatchObject({ cause: codecError });
			}));

		test("reports a failure to encode the child input with the definition codec as CodecEncodeFailedError, caused by the codec's error", () =>
			withFakeClient(async (client) => {
				const encodeError = new Error("cannot encode");
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
					codec: {
						input: () => ({
							encode: async () => {
								throw encodeError;
							},
							decode: async (payload) => payload,
						}),
					},
				});
				const parentRun = createTestWorkflowRun(client, runningWorkflowRunRecordFactory.build());

				const starting = childWorkflow.startAsChild(parentRun, "payload");
				await expect(starting).rejects.toThrow(CodecEncodeFailedError);
				await expect(starting).rejects.toMatchObject({ cause: encodeError });
			}));

		test("fails the parent when skipping the client codec on the child while the parent applied it", () =>
			withFakeClient(async (client) => {
				client[INTERNAL].codec = {
					encode: async () => {
						throw new Error("codec must not run");
					},
					decode: async (payload) => payload,
				};
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });
				const parentRun = createTestWorkflowRun(client, parentRunRecord);

				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: parentRunRecord.id,
						state: {
							status: "failed",
							cause: "self",
							error: expect.objectContaining({
								name: "ChildWorkflowRunClientCodecSkippedError",
								message: `Child workflow child-workflow:1.0.0 cannot skip the client codec when parent run ${parentRunRecord.id} applied it`,
							}),
						},
						expectedRevision: parentRunRecord.revision,
					},
					{
						revision: parentRunRecord.revision,
						state: {
							status: "failed",
							cause: "self",
							error: {
								name: "ChildWorkflowRunClientCodecSkippedError",
								message: `Child workflow child-workflow:1.0.0 cannot skip the client codec when parent run ${parentRunRecord.id} applied it`,
							},
						},
						attempts: parentRunRecord.attempts,
					}
				);

				await expect(
					childWorkflow.with("clientCodecPolicy", "skip").startAsChild(parentRun, "payload")
				).rejects.toBeInstanceOf(WorkflowRunFailedError);
			}));

		test("returns the recorded child on replay when clientCodecPolicy is skip and the parent applied the codec", () =>
			withFakeClient(async (client) => {
				client[INTERNAL].codec = {
					encode: async () => {
						throw new Error("codec must not run");
					},
					decode: async (payload) => payload,
				};
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});

				const inputHash = hashInput("payload");
				const address = getCompositeId({
					name: childWorkflow.name,
					versionId: childWorkflow.versionId,
					referenceId: inputHash,
				});
				const recordedChildRun = childWorkflowRunInfoFactory.build({
					name: childWorkflow.name,
					versionId: childWorkflow.versionId,
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({
					clientCodecApplied: true,
					childWorkflowRuns: { [address]: [recordedChildRun] },
				});
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const childRunRecord = runningWorkflowRunRecordFactory.build({
					id: recordedChildRun.id,
					clientCodecApplied: true,
				});

				client.api.workflowRun.getByIdV1.once({ id: recordedChildRun.id }, { run: childRunRecord });

				const childHandle = await childWorkflow.with("clientCodecPolicy", "skip").startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(recordedChildRun.id);
			}));

		test("skips the client codec on the child when clientCodecPolicy is skip and the parent did not apply it", () =>
			withFakeClient(async (client) => {
				client[INTERNAL].codec = {
					encode: async () => {
						throw new Error("codec must not run");
					},
					decode: async (payload) => payload,
				};
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({ clientCodecApplied: false });
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const childRunRecord = runningWorkflowRunRecordFactory.build({ clientCodecApplied: false });
				const inputHash = hashInput("payload");

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("payload"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: { clientCodecPolicy: "skip" },
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				const childHandle = await childWorkflow.with("clientCodecPolicy", "skip").startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(childRunRecord.id);
			}));

		test("applies the client codec on the child when clientCodecPolicy is apply and the parent did not apply it", () =>
			withFakeClient(async (client) => {
				const encodedInput = asOpaquePayload({ encoded: true });
				client[INTERNAL].codec = {
					encode: async (payload) => {
						expect(payload).toBe("payload");
						return encodedInput;
					},
					decode: async (payload) => payload,
				};
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({ clientCodecApplied: false });
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const childRunRecord = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });
				const inputHash = hashInput("payload");

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: encodedInput,
						clientHasherApplied: false,
						clientCodecApplied: true,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: { clientCodecPolicy: "apply" },
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				const childHandle = await childWorkflow.with("clientCodecPolicy", "apply").startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(childRunRecord.id);
			}));

		test("applies the client codec on the child when clientCodecPolicy is unset and the parent did not apply it", () =>
			withFakeClient(async (client) => {
				const encodedInput = asOpaquePayload({ encoded: true });
				client[INTERNAL].codec = {
					encode: async (payload) => {
						expect(payload).toBe("payload");
						return encodedInput;
					},
					decode: async (payload) => payload,
				};
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({ clientCodecApplied: false });
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const childRunRecord = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });
				const inputHash = hashInput("payload");

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: encodedInput,
						clientHasherApplied: false,
						clientCodecApplied: true,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: {},
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				const childHandle = await childWorkflow.startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(childRunRecord.id);
			}));

		test("hashes the child input with the parent run's hasher, not the client's", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build();
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				parentRun[INTERNAL].hasher = async () => "run-bound-hash";
				client[INTERNAL].hasher = {
					hash: async () => ({ value: "client-hash" }),
					for: async () => async () => "client-bound-hash",
				};
				const childRunRecord = runningWorkflowRunRecordFactory.build();

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("payload"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: "run-bound-hash" },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: {},
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				const childHandle = await childWorkflow.startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(childRunRecord.id);
			}));

		test("the child declares the parent's hasher, since its hash was made under it", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({ clientHasherApplied: true });
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				parentRun[INTERNAL].hasher = async () => "run-bound-hash";
				const childRunRecord = runningWorkflowRunRecordFactory.build({ clientHasherApplied: true });

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("payload"),
						clientHasherApplied: true,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: "run-bound-hash" },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: {},
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				const childHandle = await childWorkflow.startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(childRunRecord.id);
			}));

		test("throws WorkflowRunRevisionConflictError when the parent revision is stale", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build();
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const inputHash = hashInput("payload");

				client.api.workflowRun.createV1.rejectsOnce(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("payload"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: {},
					},
					Object.assign(new Error("Revision conflict"), { code: "WORKFLOW_RUN_REVISION_CONFLICT" })
				);

				await expect(childWorkflow.startAsChild(parentRun, "payload")).rejects.toThrow(
					WorkflowRunRevisionConflictError
				);
			}));

		test("reports the parent's state as unknown when creating the child gets no response", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build();
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const inputHash = hashInput("payload");

				client.api.workflowRun.createV1.rejectsOnce(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("payload"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: {},
					},
					new Error("fetch failed")
				);

				await expect(childWorkflow.startAsChild(parentRun, "payload")).rejects.toBeInstanceOf(
					WorkflowRunStateUnknownError
				);
			}));

		test("ends the parent's execution when creating the child gets no response", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build();
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const inputHash = hashInput("payload");

				client.api.workflowRun.createV1.rejectsOnce(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("payload"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: {},
					},
					new Error("fetch failed")
				);

				await expect(childWorkflow.startAsChild(parentRun, "payload")).rejects.toBeInstanceOf(
					WorkflowRunStateUnknownError
				);

				expect(() => parentRun[INTERNAL].handle[INTERNAL].assertExecutionAllowed()).toThrow(
					WorkflowRunStateUnknownError
				);
			}));

		test("reports the parent's state as unknown when fetching the created child gets no response", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build();
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const childRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("payload");

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("payload"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: {},
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.rejectsOnce({ id: childRunRecord.id }, new Error("fetch failed"));

				await expect(childWorkflow.startAsChild(parentRun, "payload")).rejects.toBeInstanceOf(
					WorkflowRunStateUnknownError
				);
			}));

		test("passes on the server's rejection of a child as it is", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build();
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const inputHash = hashInput("payload");
				const rejection = { code: "BAD_REQUEST", status: 400 };

				client.api.workflowRun.createV1.rejectsOnce(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("payload"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: {},
					},
					rejection
				);

				await expect(childWorkflow.startAsChild(parentRun, "payload")).rejects.toBe(rejection);
			}));

		test("propagates the parent's pool to the child run", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({ options: { pool: "eu-west" } });
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const childRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("payload");

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("payload"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: { pool: "eu-west" },
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				const childHandle = await childWorkflow.startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(childRunRecord.id);
			}));

		test("the child's own pool wins over the parent's", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({ options: { pool: "eu-west" } });
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const childRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("payload");

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("payload"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: { pool: "us-east" },
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				const childHandle = await childWorkflow.with("pool", "us-east").startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(childRunRecord.id);
			}));

		test("the child inherits the parent's priority when it sets none", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({ options: { priority: 2 } });
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const childRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("payload");

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("payload"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: { priority: 2 },
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				const childHandle = await childWorkflow.startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(childRunRecord.id);
			}));

		test("the child's own priority wins over the parent's", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({ options: { priority: 7 } });
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const childRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("payload");

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("payload"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: { priority: 1 },
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				const childHandle = await childWorkflow.with("priority", 1).startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(childRunRecord.id);
			}));

		test("returns the recorded child run on replay without creating a new one", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});

				const inputHash = hashInput("payload");
				const address = getCompositeId({
					name: childWorkflow.name,
					versionId: childWorkflow.versionId,
					referenceId: inputHash,
				});
				const recordedChildRun = childWorkflowRunInfoFactory.build({
					name: childWorkflow.name,
					versionId: childWorkflow.versionId,
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({
					childWorkflowRuns: { [address]: [recordedChildRun] },
				});
				const parentRun = createTestWorkflowRun(client, parentRunRecord);

				client.api.workflowRun.getByIdV1.once(
					{ id: recordedChildRun.id },
					{ run: runningWorkflowRunRecordFactory.build({ id: recordedChildRun.id }) }
				);

				const childHandle = await childWorkflow.startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(recordedChildRun.id);
			}));

		test("returns a handle whose wait decodes the completed output with the definition codec when replaying a recorded child", () =>
			withFakeClient(async (client) => {
				const storedOutput = asOpaquePayload({ def: "done" });
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
					codec: {
						output: () => ({
							encode: async (payload) => {
								expect(payload).toBe("done");
								return { def: "done" };
							},
							decode: async (payload) => {
								expect(payload).toEqual(storedOutput);
								return "done";
							},
						}),
					},
				});

				const inputHash = hashInput("payload");
				const address = getCompositeId({
					name: childWorkflow.name,
					versionId: childWorkflow.versionId,
					referenceId: inputHash,
				});
				const recordedChildRun = childWorkflowRunInfoFactory.build({
					name: childWorkflow.name,
					versionId: childWorkflow.versionId,
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({
					childWorkflowRuns: { [address]: [recordedChildRun] },
					terminalChildWorkflowRunSignals: {
						[recordedChildRun.id]: {
							state: { status: "completed", output: storedOutput, definitionOutputCodecApplied: true },
						},
					},
				});
				const parentRun = createTestWorkflowRun(client, parentRunRecord);

				client.api.workflowRun.getByIdV1.once(
					{ id: recordedChildRun.id },
					{ run: runningWorkflowRunRecordFactory.build({ id: recordedChildRun.id }) }
				);

				const childHandle = await childWorkflow.startAsChild(parentRun, "payload");

				expect(await childHandle.wait()).toEqual({
					success: true,
					state: { status: "completed", output: "done" },
				});
			}));

		test("replays startAsChild and resolves wait when the child expects an input codec the definition lacks", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});

				const inputHash = hashInput("payload");
				const address = getCompositeId({
					name: childWorkflow.name,
					versionId: childWorkflow.versionId,
					referenceId: inputHash,
				});
				const recordedChildRun = childWorkflowRunInfoFactory.build({
					name: childWorkflow.name,
					versionId: childWorkflow.versionId,
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({
					childWorkflowRuns: { [address]: [recordedChildRun] },
					terminalChildWorkflowRunSignals: {
						[recordedChildRun.id]: {
							state: { status: "completed", output: asOpaquePayload("done"), definitionOutputCodecApplied: false },
						},
					},
				});
				const parentRun = createTestWorkflowRun(client, parentRunRecord);

				client.api.workflowRun.getByIdV1.once(
					{ id: recordedChildRun.id },
					{ run: runningWorkflowRunRecordFactory.build({ id: recordedChildRun.id, definitionInputCodecApplied: true }) }
				);

				const childHandle = await childWorkflow.startAsChild(parentRun, "payload");

				expect(await childHandle.wait()).toEqual({
					success: true,
					state: { status: "completed", output: "done" },
				});
			}));

		test("reports the parent's state as unknown when fetching the recorded child on replay gets no response", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});

				const inputHash = hashInput("payload");
				const address = getCompositeId({
					name: childWorkflow.name,
					versionId: childWorkflow.versionId,
					referenceId: inputHash,
				});
				const recordedChildRun = childWorkflowRunInfoFactory.build({
					name: childWorkflow.name,
					versionId: childWorkflow.versionId,
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({
					childWorkflowRuns: { [address]: [recordedChildRun] },
				});
				const parentRun = createTestWorkflowRun(client, parentRunRecord);

				client.api.workflowRun.getByIdV1.rejectsOnce({ id: recordedChildRun.id }, new Error("fetch failed"));

				await expect(childWorkflow.startAsChild(parentRun, "payload")).rejects.toBeInstanceOf(
					WorkflowRunStateUnknownError
				);
			}));

		test("fails the parent with a non-determinism error when no recorded child matches", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});

				const mismatchedAddress = getCompositeId({
					name: childWorkflow.name,
					versionId: childWorkflow.versionId,
					referenceId: "aaaaaaaa8d04e7aa",
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({
					childWorkflowRuns: {
						[mismatchedAddress]: [
							childWorkflowRunInfoFactory.build({
								name: childWorkflow.name,
								versionId: childWorkflow.versionId,
								inputHash: "aaaaaaaa8d04e7aa",
							}),
						],
					},
				});
				const parentRun = createTestWorkflowRun(client, parentRunRecord);

				const message = `Replay divergence for workflow run ${parentRunRecord.id}: the code called child workflow "child-workflow" version "1.0.0" (reference "order-7"), but the next unused entries are child workflow "child-workflow" version "1.0.0" (input 8d04e7aa)`;
				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: parentRunRecord.id,
						state: {
							status: "failed",
							cause: "self",
							error: expect.objectContaining({ name: "NonDeterminismError", message }),
						},
						expectedRevision: parentRunRecord.revision,
					},
					{
						revision: parentRunRecord.revision,
						state: { status: "failed", cause: "self", error: { name: "NonDeterminismError", message: "divergence" } },
						attempts: parentRunRecord.attempts,
					}
				);

				await expect(
					childWorkflow.with("reference.id", "order-7").startAsChild(parentRun, "payload")
				).rejects.toBeInstanceOf(NonDeterminismError);
			}));

		test("logs the same divergence error the parent saves", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});

				const mismatchedAddress = getCompositeId({
					name: childWorkflow.name,
					versionId: childWorkflow.versionId,
					referenceId: "aaaaaaaa8d04e7aa",
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build({
					childWorkflowRuns: {
						[mismatchedAddress]: [
							childWorkflowRunInfoFactory.build({
								name: childWorkflow.name,
								versionId: childWorkflow.versionId,
								inputHash: "aaaaaaaa8d04e7aa",
							}),
						],
					},
				});
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const errorLog = vi.spyOn(client.logger, "error");

				const message = `Replay divergence for workflow run ${parentRunRecord.id}: the code called child workflow "child-workflow" version "1.0.0" (reference "order-7"), but the next unused entries are child workflow "child-workflow" version "1.0.0" (input 8d04e7aa)`;
				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: parentRunRecord.id,
						state: {
							status: "failed",
							cause: "self",
							error: expect.objectContaining({ name: "NonDeterminismError", message }),
						},
						expectedRevision: parentRunRecord.revision,
					},
					{
						revision: parentRunRecord.revision,
						state: { status: "failed", cause: "self", error: { name: "NonDeterminismError", message: "divergence" } },
						attempts: parentRunRecord.attempts,
					}
				);

				await expect(
					childWorkflow.with("reference.id", "order-7").startAsChild(parentRun, "payload")
				).rejects.toBeInstanceOf(NonDeterminismError);

				expect(errorLog.mock.calls).toEqual([
					[
						"Replay divergence",
						{
							"aiki.workflowName": "child-workflow",
							"aiki.inputHash": hashInput("payload"),
							err: expect.objectContaining({ name: "NonDeterminismError", message }),
							"aiki.referenceId": "order-7",
						},
					],
				]);
			}));

		test("throws WorkflowRunNotExecutableError when the parent is not executable", () =>
			withFakeClient(async (client) => {
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
				});
				const parentRun = createTestWorkflowRun(client, pausedWorkflowRunRecordFactory.build());

				await expect(childWorkflow.startAsChild(parentRun, "payload")).rejects.toBeInstanceOf(
					WorkflowRunNotExecutableError
				);
			}));

		test("forwards the schema-parsed input to createV1", () =>
			withFakeClient(async (client) => {
				const toUpperCase: StandardSchemaV1<string> = {
					"~standard": {
						version: 1,
						vendor: "test",
						validate: (value) => ({ value: String(value).toUpperCase() }),
					},
				};
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
					schema: { input: toUpperCase },
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build();
				const parentRun = createTestWorkflowRun(client, parentRunRecord);
				const childRunRecord = runningWorkflowRunRecordFactory.build();
				const inputHash = hashInput("PAYLOAD");

				client.api.workflowRun.createV1.once(
					{
						name: "child-workflow",
						versionId: "1.0.0",
						input: asOpaquePayload("PAYLOAD"),
						clientHasherApplied: false,
						clientCodecApplied: false,
						definitionInputCodecApplied: false,
						inputHash: { value: inputHash },
						parent: { workflowRunId: parentRunRecord.id, expectedRevision: parentRunRecord.revision, sequence: 1 },
						options: {},
					},
					{ id: childRunRecord.id }
				);
				client.api.workflowRun.getByIdV1.once({ id: childRunRecord.id }, { run: childRunRecord });

				const childHandle = await childWorkflow.startAsChild(parentRun, "payload");

				expect(childHandle.run.id).toBe(childRunRecord.id);
			}));

		test("fails the parent when the input schema rejects", () =>
			withFakeClient(async (client) => {
				const alwaysInvalid: StandardSchemaV1<string> = {
					"~standard": {
						version: 1,
						vendor: "test",
						validate: () => ({ issues: [{ message: "invalid input" }] }),
					},
				};
				const childWorkflow = workflow({ name: "child-workflow" }).v("1.0.0", {
					async handler(_run, payload: string) {
						return payload;
					},
					schema: { input: alwaysInvalid },
				});
				const parentRunRecord = runningWorkflowRunRecordFactory.build();
				const parentRun = createTestWorkflowRun(client, parentRunRecord);

				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: parentRunRecord.id,
						state: {
							status: "failed",
							cause: "self",
							error: expect.objectContaining({ name: "SchemaValidationError" }),
						},
						expectedRevision: parentRunRecord.revision,
					},
					{
						revision: parentRunRecord.revision,
						state: {
							status: "failed",
							cause: "self",
							error: { name: "SchemaValidationError", message: JSON.stringify([{ message: "invalid input" }]) },
						},
						attempts: parentRunRecord.attempts,
					}
				);

				await expect(childWorkflow.startAsChild(parentRun, "payload")).rejects.toBeInstanceOf(WorkflowRunFailedError);
			}));
	});
});

describe("getting a run handle", () => {
	test("getHandleById returns a handle to the run fetched by id under the workflow version", () =>
		withFakeClient(async (client) => {
			const workflowVersion = workflow({ name: "orders" }).v("1.0.0", {
				async handler() {},
			});
			const runRecord = runningWorkflowRunRecordFactory.build({ name: "orders", versionId: "1.0.0" });

			client.api.workflowRun.getByIdV1.once(
				{ id: runRecord.id, workflow: { name: "orders", versionId: "1.0.0" } },
				{ run: runRecord }
			);

			const handle = await workflowVersion.getHandleById(client, runRecord.id);

			expect(handle.run.id).toBe(runRecord.id);
		}));

	test("getHandleById returns a handle that can cancel a run whose input codec the definition lacks", () =>
		withFakeClient(async (client) => {
			const workflowVersion = workflow({ name: "orders" }).v("1.0.0", {
				async handler() {},
			});
			const runRecord = runningWorkflowRunRecordFactory.build({
				name: "orders",
				versionId: "1.0.0",
				definitionInputCodecApplied: true,
			});

			client.api.workflowRun.getByIdV1.once(
				{ id: runRecord.id, workflow: { name: "orders", versionId: "1.0.0" } },
				{ run: runRecord }
			);
			client.api.workflowRun.transitionStateV1.once(
				{ type: "pessimistic", id: runRecord.id, state: { status: "cancelled", explanation: undefined } },
				{ revision: runRecord.revision + 1, state: { status: "cancelled" }, attempts: runRecord.attempts }
			);

			const handle = await workflowVersion.getHandleById(client, runRecord.id);
			await handle.cancel();

			expect(handle.run.state).toEqual({ status: "cancelled" });
		}));

	test("getHandleById returns a handle whose wait decodes the completed output with the definition codec", () =>
		withFakeClient(async (client) => {
			const storedOutput = asOpaquePayload({ def: "done" });
			const workflowVersion = workflow({ name: "orders" }).v("1.0.0", {
				async handler() {
					return "done";
				},
				codec: {
					output: () => ({
						encode: async (payload) => {
							expect(payload).toBe("done");
							return { def: "done" };
						},
						decode: async (payload) => {
							expect(payload).toEqual(storedOutput);
							return "done";
						},
					}),
				},
			});
			const runRecord = runningWorkflowRunRecordFactory.build({ name: "orders", versionId: "1.0.0" });

			client.api.workflowRun.getByIdV1.once(
				{ id: runRecord.id, workflow: { name: "orders", versionId: "1.0.0" } },
				{ run: runRecord }
			);

			const handle = await workflowVersion.getHandleById(client, runRecord.id);

			client.api.workflowRun.hasTerminatedV1.once({ id: runRecord.id }, { terminated: true });
			client.api.workflowRun.getByIdV1.once(
				{ id: runRecord.id },
				{
					run: {
						...baseWorkflowRunRecordFactory.build({ id: runRecord.id }),
						state: { status: "completed", output: storedOutput, definitionOutputCodecApplied: true },
					},
				}
			);

			expect(await handle.wait()).toEqual({
				success: true,
				state: { status: "completed", output: "done" },
			});
		}));

	test("getHandleByReferenceId looks the run up by the workflow name, version, and reference id", () =>
		withFakeClient(async (client) => {
			const workflowVersion = workflow({ name: "orders" }).v("1.0.0", {
				async handler() {},
			});
			const runRecord = runningWorkflowRunRecordFactory.build();

			client.api.workflowRun.getByReferenceIdV1.once(
				{ name: "orders", versionId: "1.0.0", referenceId: "order-42" },
				{ run: runRecord }
			);

			const handle = await workflowVersion.getHandleByReferenceId(client, "order-42");

			expect(handle.run.id).toBe(runRecord.id);
		}));

	test("getHandleByReferenceId returns a handle whose wait decodes the completed output with the definition codec", () =>
		withFakeClient(async (client) => {
			const storedOutput = asOpaquePayload({ def: "done" });
			const workflowVersion = workflow({ name: "orders" }).v("1.0.0", {
				async handler() {
					return "done";
				},
				codec: {
					output: () => ({
						encode: async (payload) => {
							expect(payload).toBe("done");
							return { def: "done" };
						},
						decode: async (payload) => {
							expect(payload).toEqual(storedOutput);
							return "done";
						},
					}),
				},
			});
			const runRecord = runningWorkflowRunRecordFactory.build();

			client.api.workflowRun.getByReferenceIdV1.once(
				{ name: "orders", versionId: "1.0.0", referenceId: "order-42" },
				{ run: runRecord }
			);

			const handle = await workflowVersion.getHandleByReferenceId(client, "order-42");

			client.api.workflowRun.hasTerminatedV1.once({ id: runRecord.id }, { terminated: true });
			client.api.workflowRun.getByIdV1.once(
				{ id: runRecord.id },
				{
					run: {
						...baseWorkflowRunRecordFactory.build({ id: runRecord.id }),
						state: { status: "completed", output: storedOutput, definitionOutputCodecApplied: true },
					},
				}
			);

			expect(await handle.wait()).toEqual({
				success: true,
				state: { status: "completed", output: "done" },
			});
		}));
});
