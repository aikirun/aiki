import { createBinaryLatch } from "@aikirun/lib/async";
import { asConfigProvider } from "@aikirun/lib/config";
import { hashInput } from "@aikirun/lib/crypto";
import { getCompositeId } from "@aikirun/lib/id";
import { withFakeClient } from "@aikirun/testing/client";
import {
	baseWorkflowRunRecordFactory,
	runningWorkflowRunRecordFactory,
	workflowRunStateByStatus,
} from "@aikirun/testing/data-factory/workflow/run";
import {
	awaitingRetryTaskInfoFactory,
	completedTaskInfoFactory,
	failedTaskInfoFactory,
	runningTaskInfoFactory,
} from "@aikirun/testing/data-factory/workflow/task";
import { asOpaquePayload } from "@aikirun/testing/payload";
import type { Client } from "@aikirun/types/client";
import type { BoundHasher } from "@aikirun/types/infra/hasher";
import { INTERNAL } from "@aikirun/types/symbols";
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
import {
	TaskDefinitionOutputCodecMissingError,
	TaskFailedError,
	type TaskId,
	type TaskName,
} from "@aikirun/types/workflow/task";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { describe, expect, expectTypeOf, test, vi } from "vitest";

import type { WorkflowRun } from "./run";
import type { WorkflowDefinitionCodec } from "./run/codec";
import type { ControlFlowError } from "./run/execution/control-flow-error";
import { createReplayManifest } from "./run/execution/replay/manifest";
import { createTaskCallOrderTracker } from "./run/execution/task-call-order";
import { taskExecutionTracker } from "./run/execution/task-execution-tracker";
import { workflowRunHandle } from "./run/handle/workflow-run";
import { type Task, task } from "./task";

function createTestWorkflowRun(
	client: Client,
	record: WorkflowRunRecord,
	options: { maxInlineWaitMs?: number; definitionCodec?: WorkflowDefinitionCodec; hasher?: BoundHasher } = {}
): WorkflowRun<null, Record<string, never>> {
	const handle = workflowRunHandle(client, record, { definitionCodec: options.definitionCodec });
	return {
		id: record.id as WorkflowRunId,
		name: record.name as WorkflowName,
		versionId: record.versionId as WorkflowVersionId,
		options: record.options ?? {},
		logger: client.logger,
		sleep: () => {
			throw new Error("sleep is not used in task unit tests");
		},
		events: {},
		context: null,
		[INTERNAL]: {
			handle,
			replayManifest: createReplayManifest(record),
			claimTaskCallOrder: createTaskCallOrderTracker(record.nextTaskCallOrdinal),
			createTaskExecutionTracker: taskExecutionTracker(handle, client.logger).create,
			configProvider: asConfigProvider(() => ({
				claimRefreshIntervalMs: 30_000,
				maxInlineWaitMs: options.maxInlineWaitMs ?? 10,
			})),
			hasher: options.hasher ?? hashInput,
			createContext: () => null,
		},
	};
}

describe("task", () => {
	describe("start", () => {
		for (const status of ["queued", "running"] as const) {
			test(`creates the task, then completes it with the handler output when the run is ${status}`, () =>
				withFakeClient(async (client) => {
					const runRecord = { ...baseWorkflowRunRecordFactory.build(), state: workflowRunStateByStatus[status] };
					const run = createTestWorkflowRun(client, runRecord);

					const sendEmail = task({
						name: "send-email",
						handler: async (to: string): Promise<string> => `Sent to ${to}`,
					});

					const input = "info@aiki.run";
					const inputHash = hashInput(input);
					const output = "Sent to info@aiki.run";

					const runningTaskInfo = runningTaskInfoFactory.build({ name: sendEmail.name });
					const completedTaskInfo = completedTaskInfoFactory.build({
						id: runningTaskInfo.id,
						name: sendEmail.name,
						state: { output: asOpaquePayload(output) },
					});

					client.api.task.transitionStateV1
						.once(
							{
								type: "create",
								input: asOpaquePayload(input),
								inputHash,
								taskName: sendEmail.name,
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
								state: completedTaskInfo.state,
								workflowRunId: runRecord.id,
								expectedWorkflowRunRevision: runRecord.revision,
								sequence: 2,
							},
							{ taskInfo: completedTaskInfo }
						);

					expect(await sendEmail.start(run, input)).toBe(output);
				}));
		}

		test("creates the task with the input hash an async run hasher resolves to", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);
				run[INTERNAL].hasher = async () => "run-bound-hash";

				const sendEmail = task({
					name: "send-email",
					handler: async (to: string): Promise<string> => `Sent to ${to}`,
				});

				const input = "info@aiki.run";
				const output = "Sent to info@aiki.run";

				const runningTaskInfo = runningTaskInfoFactory.build({ name: sendEmail.name });
				const completedTaskInfo = completedTaskInfoFactory.build({
					id: runningTaskInfo.id,
					name: sendEmail.name,
					state: { output: asOpaquePayload(output) },
				});

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(input),
							inputHash: "run-bound-hash",
							taskName: sendEmail.name,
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
							state: completedTaskInfo.state,
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: completedTaskInfo }
					);

				expect(await sendEmail.start(run, input)).toBe(output);
			}));

		test("encodes task input and output before sending them to the server", () =>
			withFakeClient(async (client) => {
				const input = "info@aiki.run";
				const output = "Sent to info@aiki.run";
				const encodedInput = asOpaquePayload({ encodedInput: true });
				const encodedOutput = asOpaquePayload({ encodedOutput: true });
				client[INTERNAL].codec = {
					encode: async (payload) => {
						if (payload === input) {
							return encodedInput;
						}
						if (payload === output) {
							return encodedOutput;
						}
						return payload;
					},
					decode: async (payload) => payload,
				};

				const runRecord = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });
				const run = createTestWorkflowRun(client, runRecord);

				const sendEmail = task({
					name: "send-email",
					handler: async (to: string): Promise<string> => `Sent to ${to}`,
				});

				const inputHash = hashInput(input);
				const runningTaskInfo = runningTaskInfoFactory.build({ name: sendEmail.name });
				const completedTaskInfo = completedTaskInfoFactory.build({
					id: runningTaskInfo.id,
					name: sendEmail.name,
					state: { output: encodedOutput },
				});

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: encodedInput,
							inputHash,
							taskName: sendEmail.name,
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
							state: completedTaskInfo.state,
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: completedTaskInfo }
					);

				expect(await sendEmail.start(run, input)).toBe(output);
			}));

		test("encodes through the task definition codec then the client codec", () =>
			withFakeClient(async (client) => {
				const input = "info@aiki.run";
				const output = "Sent to info@aiki.run";
				const storedInput = asOpaquePayload({ client: { def: input } });
				const storedOutput = asOpaquePayload({ client: { def: output } });
				client[INTERNAL].codec = {
					encode: async (payload) => {
						expect(payload).toEqual({ def: expect.any(String) });
						return { client: payload };
					},
					decode: async (payload) => payload,
				};

				const runRecord = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });
				const run = createTestWorkflowRun(client, runRecord);

				const sendEmail = task({
					name: "send-email",
					handler: async (to: string): Promise<string> => `Sent to ${to}`,
					codec: {
						input: () => ({
							encode: async (payload) => {
								expect(payload).toBe(input);
								return { def: payload as string };
							},
							decode: async (payload) => payload,
						}),
						output: () => ({
							encode: async (payload) => {
								expect(payload).toBe(output);
								return { def: payload as string };
							},
							decode: async (payload) => payload,
						}),
					},
				});

				const inputHash = hashInput(input);
				const runningTaskInfo = runningTaskInfoFactory.build({ name: sendEmail.name });
				const completedTaskInfo = completedTaskInfoFactory.build({
					id: runningTaskInfo.id,
					name: sendEmail.name,
					state: { output: storedOutput, definitionOutputCodecApplied: true },
				});

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: storedInput,
							inputHash,
							taskName: sendEmail.name,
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
								status: "completed",
								output: storedOutput,
								definitionOutputCodecApplied: true,
							},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: completedTaskInfo }
					);

				expect(await sendEmail.start(run, input)).toBe(output);
			}));

		test("still applies the task definition codec when the run skipped the client codec", () =>
			withFakeClient(async (client) => {
				const input = "info@aiki.run";
				const output = "Sent to info@aiki.run";
				const storedInput = asOpaquePayload({ def: input });
				const storedOutput = asOpaquePayload({ def: output });
				client[INTERNAL].codec = {
					encode: async () => {
						throw new Error("client codec must not run");
					},
					decode: async () => {
						throw new Error("client codec must not run");
					},
				};

				const runRecord = runningWorkflowRunRecordFactory.build({ clientCodecApplied: false });
				const run = createTestWorkflowRun(client, runRecord);

				const sendEmail = task({
					name: "send-email",
					handler: async (to: string): Promise<string> => `Sent to ${to}`,
					codec: {
						input: () => ({
							encode: async (payload) => {
								expect(payload).toBe(input);
								return { def: payload as string };
							},
							decode: async (payload) => payload,
						}),
						output: () => ({
							encode: async (payload) => {
								expect(payload).toBe(output);
								return { def: payload as string };
							},
							decode: async (payload) => payload,
						}),
					},
				});

				const inputHash = hashInput(input);
				const runningTaskInfo = runningTaskInfoFactory.build({ name: sendEmail.name });
				const completedTaskInfo = completedTaskInfoFactory.build({
					id: runningTaskInfo.id,
					name: sendEmail.name,
					state: { output: storedOutput, definitionOutputCodecApplied: true },
				});

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: storedInput,
							inputHash,
							taskName: sendEmail.name,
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
								status: "completed",
								output: storedOutput,
								definitionOutputCodecApplied: true,
							},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: completedTaskInfo }
					);

				expect(await sendEmail.start(run, input)).toBe(output);
			}));

		test("decodes through the client codec then the task definition codec when replaying a completed task", () =>
			withFakeClient(async (client) => {
				const input = { to: "info@aiki.run" };
				const output = "previously-sent";
				const storedOutput = asOpaquePayload({ client: { def: output } });
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: "send-email", referenceId: inputHash });
				const recordedTask = completedTaskInfoFactory.build({
					name: "send-email",
					state: { output: storedOutput, definitionOutputCodecApplied: true },
				});
				const runRecord = runningWorkflowRunRecordFactory.build({
					clientCodecApplied: true,
					tasks: { [address]: [recordedTask] },
				});
				client[INTERNAL].codec = {
					encode: async (payload) => payload,
					decode: async (payload) => {
						expect(payload).toEqual({ client: { def: output } });
						return (payload as { client: unknown }).client;
					},
				};
				const run = createTestWorkflowRun(client, runRecord);

				let handlerCalls = 0;
				const sendEmail = task<{ to: string }, string, never, { def: string }>({
					name: "send-email",
					handler: async () => {
						handlerCalls++;
						return "freshly-sent";
					},
					codec: {
						output: () => ({
							encode: async (payload) => ({ def: payload as string }),
							decode: async (payload) => {
								expect(payload).toEqual({ def: output });
								return (payload as { def: string }).def;
							},
						}),
					},
				});

				expect(await sendEmail.start(run, input)).toBe(output);
				expect(handlerCalls).toBe(0);
			}));

		test("throws TaskDefinitionOutputCodecMissingError when replaying a completed task that expects a missing output codec", () =>
			withFakeClient(async (client) => {
				const input = { to: "info@aiki.run" };
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: "send-email", referenceId: inputHash });
				const recordedTask = completedTaskInfoFactory.build({
					name: "send-email",
					state: { output: asOpaquePayload("previously-sent"), definitionOutputCodecApplied: true },
				});
				const runRecord = runningWorkflowRunRecordFactory.build({
					tasks: { [address]: [recordedTask] },
				});
				const run = createTestWorkflowRun(client, runRecord);

				const sendEmail = task<{ to: string }, string>({
					name: "send-email",
					handler: async () => "freshly-sent",
				});

				await expect(sendEmail.start(run, input)).rejects.toBeInstanceOf(TaskDefinitionOutputCodecMissingError);
			}));

		test("throws CodecInitFailedError when the task definition codec factory throws", () =>
			withFakeClient(async (client) => {
				const initError = new Error("factory failed");
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				const sendEmail = task({
					name: "send-email",
					handler: async (to: string): Promise<string> => `Sent to ${to}`,
					codec: {
						input: () => {
							throw initError;
						},
					},
				});

				const starting = sendEmail.start(run, "info@aiki.run");
				await expect(starting).rejects.toBeInstanceOf(CodecInitFailedError);
				await expect(starting).rejects.toMatchObject({ cause: initError });
			}));

		test("throws ClientHasherMissingError and does not create the task when its input codec encrypts and the client has no hasher", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				const sendEmail = task({
					name: "send-email",
					handler: async (to: string): Promise<string> => `Sent to ${to}`,
					codec: {
						input: Object.assign(
							() => ({
								encode: async () => ({ encrypted: "ciphertext" }),
								decode: async () => "info@aiki.run",
							}),
							{ encrypts: true as const }
						),
					},
				});

				const starting = sendEmail.start(run, "info@aiki.run");
				await expect(starting).rejects.toBeInstanceOf(ClientHasherMissingError);
				await expect(starting).rejects.toMatchObject({ neededBy: { type: "task", name: "send-email" } });
			}));

		test("starts the task when its input codec encrypts and the client has a hasher, even if the run's own input hash is the plain one", () =>
			withFakeClient(async (client) => {
				client[INTERNAL].hasher = { hash: async () => ({ value: "client-hash" }), for: async () => null };
				const runRecord = runningWorkflowRunRecordFactory.build({ clientHasherApplied: false });
				// createTestWorkflowRun gives the run the plain hasher, the one a run with clientHasherApplied false uses
				const run = createTestWorkflowRun(client, runRecord);

				const sendEmail = task({
					name: "send-email",
					handler: async (to: string): Promise<string> => `Sent to ${to}`,
					codec: {
						input: Object.assign(
							() => ({
								encode: async () => ({ encrypted: "ciphertext" }),
								decode: async () => "info@aiki.run",
							}),
							{ encrypts: true as const }
						),
					},
				});

				const runningTaskInfo = runningTaskInfoFactory.build({ name: sendEmail.name });
				const completedTaskInfo = completedTaskInfoFactory.build({
					id: runningTaskInfo.id,
					name: sendEmail.name,
					state: { output: asOpaquePayload("Sent to info@aiki.run"), definitionOutputCodecApplied: false },
				});

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload({ encrypted: "ciphertext" }),
							inputHash: hashInput("info@aiki.run"),
							taskName: sendEmail.name,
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
								status: "completed",
								output: asOpaquePayload("Sent to info@aiki.run"),
								definitionOutputCodecApplied: false,
							},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: completedTaskInfo }
					);

				expect(await sendEmail.start(run, "info@aiki.run")).toBe("Sent to info@aiki.run");
			}));

		test("reports a failure to encode the input with the task definition codec as CodecEncodeFailedError, caused by the codec's error", () =>
			withFakeClient(async (client) => {
				const encodeError = new Error("cannot encode input");
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				const sendEmail = task({
					name: "send-email",
					handler: async (to: string): Promise<string> => `Sent to ${to}`,
					codec: {
						input: () => ({
							encode: async () => {
								throw encodeError;
							},
							decode: async (payload) => payload,
						}),
					},
				});

				const starting = sendEmail.start(run, "info@aiki.run");
				await expect(starting).rejects.toBeInstanceOf(CodecEncodeFailedError);
				await expect(starting).rejects.toMatchObject({ cause: encodeError });
			}));

		test("reports a failure to encode the output with the task definition codec as CodecEncodeFailedError, caused by the codec's error", () =>
			withFakeClient(async (client) => {
				const encodeError = new Error("cannot encode output");
				const input = "info@aiki.run";
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				const sendEmail = task({
					name: "send-email",
					handler: async (to: string): Promise<string> => `Sent to ${to}`,
					codec: {
						output: () => ({
							encode: async () => {
								throw encodeError;
							},
							decode: async (payload) => payload,
						}),
					},
				});

				const inputHash = hashInput(input);
				const runningTaskInfo = runningTaskInfoFactory.build({ name: sendEmail.name });
				client.api.task.transitionStateV1.once(
					{
						type: "create",
						input: asOpaquePayload(input),
						inputHash,
						taskName: sendEmail.name,
						options: {},
						workflowRunId: runRecord.id,
						expectedWorkflowRunRevision: runRecord.revision,
						callOrdinal: 0,
						sequence: 1,
					},
					{ taskInfo: runningTaskInfo }
				);

				const starting = sendEmail.start(run, input);
				await expect(starting).rejects.toBeInstanceOf(CodecEncodeFailedError);
				await expect(starting).rejects.toMatchObject({ cause: encodeError });
			}));

		test("reports a failure to decode the output with the task definition codec as CodecDecodeFailedError, caused by the codec's error", () =>
			withFakeClient(async (client) => {
				const decodeError = new Error("cannot decode output");
				const input = { to: "info@aiki.run" };
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: "send-email", referenceId: inputHash });
				const recordedTask = completedTaskInfoFactory.build({
					name: "send-email",
					state: { output: asOpaquePayload({ def: "previously-sent" }), definitionOutputCodecApplied: true },
				});
				const runRecord = runningWorkflowRunRecordFactory.build({
					tasks: { [address]: [recordedTask] },
				});
				const run = createTestWorkflowRun(client, runRecord);

				const sendEmail = task<{ to: string }, string, never, { def: string }>({
					name: "send-email",
					handler: async () => "freshly-sent",
					codec: {
						output: () => ({
							encode: async (payload) => ({ def: payload as string }),
							decode: async () => {
								throw decodeError;
							},
						}),
					},
				});

				const starting = sendEmail.start(run, input);
				await expect(starting).rejects.toBeInstanceOf(CodecDecodeFailedError);
				await expect(starting).rejects.toMatchObject({ cause: decodeError });
			}));

		test("encodes input through the definition codec and records definitionOutputCodecApplied false on output when only the input codec is configured", () =>
			withFakeClient(async (client) => {
				const input = "info@aiki.run";
				const output = "Sent to info@aiki.run";
				const storedInput = asOpaquePayload({ def: input });
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				const sendEmail = task({
					name: "send-email",
					handler: async (to: string): Promise<string> => `Sent to ${to}`,
					codec: {
						input: () => ({
							encode: async (payload) => ({ def: payload as string }),
							decode: async (payload) => payload,
						}),
					},
				});

				const inputHash = hashInput(input);
				const runningTaskInfo = runningTaskInfoFactory.build({ name: sendEmail.name });
				const completedTaskInfo = completedTaskInfoFactory.build({
					id: runningTaskInfo.id,
					name: sendEmail.name,
					state: { output: asOpaquePayload(output), definitionOutputCodecApplied: false },
				});

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: storedInput,
							inputHash,
							taskName: sendEmail.name,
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
								status: "completed",
								output: asOpaquePayload(output),
								definitionOutputCodecApplied: false,
							},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: completedTaskInfo }
					);

				expect(await sendEmail.start(run, input)).toBe(output);
			}));

		test("records definitionOutputCodecApplied true on output when only the output codec is configured", () =>
			withFakeClient(async (client) => {
				const input = "info@aiki.run";
				const output = "Sent to info@aiki.run";
				const storedOutput = asOpaquePayload({ def: output });
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				const sendEmail = task({
					name: "send-email",
					handler: async (to: string): Promise<string> => `Sent to ${to}`,
					codec: {
						output: () => ({
							encode: async (payload) => ({ def: payload as string }),
							decode: async (payload) => payload,
						}),
					},
				});

				const inputHash = hashInput(input);
				const runningTaskInfo = runningTaskInfoFactory.build({ name: sendEmail.name });
				const completedTaskInfo = completedTaskInfoFactory.build({
					id: runningTaskInfo.id,
					name: sendEmail.name,
					state: { output: storedOutput, definitionOutputCodecApplied: true },
				});

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(input),
							inputHash,
							taskName: sendEmail.name,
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
								status: "completed",
								output: storedOutput,
								definitionOutputCodecApplied: true,
							},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: completedTaskInfo }
					);

				expect(await sendEmail.start(run, input)).toBe(output);
			}));

		test("decodes through the client codec only when replaying a completed task that recorded definitionOutputCodecApplied false even though a definition codec is present", () =>
			withFakeClient(async (client) => {
				const input = { to: "info@aiki.run" };
				const output = "previously-sent";
				const storedOutput = asOpaquePayload({ client: output });
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: "send-email", referenceId: inputHash });
				const recordedTask = completedTaskInfoFactory.build({
					name: "send-email",
					state: { output: storedOutput, definitionOutputCodecApplied: false },
				});
				const runRecord = runningWorkflowRunRecordFactory.build({
					clientCodecApplied: true,
					tasks: { [address]: [recordedTask] },
				});
				client[INTERNAL].codec = {
					encode: async (payload) => payload,
					decode: async (payload) => {
						expect(payload).toEqual(storedOutput);
						return (payload as { client: string }).client;
					},
				};
				const run = createTestWorkflowRun(client, runRecord);

				let handlerCalls = 0;
				const sendEmail = task<{ to: string }, string, never, { def: string }>({
					name: "send-email",
					handler: async () => {
						handlerCalls++;
						return "freshly-sent";
					},
					codec: {
						output: () => ({
							encode: async (payload) => ({ def: payload as string }),
							decode: async () => {
								throw new Error("definition output codec must not run when definitionOutputCodecApplied is false");
							},
						}),
					},
				});

				expect(await sendEmail.start(run, input)).toBe(output);
				expect(handlerCalls).toBe(0);
			}));

		test("does not instantiate the input codec when replaying a completed task", () =>
			withFakeClient(async (client) => {
				const input = { to: "info@aiki.run" };
				const output = "previously-sent";
				const storedOutput = asOpaquePayload({ def: output });
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: "send-email", referenceId: inputHash });
				const recordedTask = completedTaskInfoFactory.build({
					name: "send-email",
					state: { output: storedOutput, definitionOutputCodecApplied: true },
				});
				const runRecord = runningWorkflowRunRecordFactory.build({
					tasks: { [address]: [recordedTask] },
				});
				const run = createTestWorkflowRun(client, runRecord);

				let handlerCalls = 0;
				const sendEmail = task<{ to: string }, string, never, { def: string }>({
					name: "send-email",
					handler: async () => {
						handlerCalls++;
						return "freshly-sent";
					},
					codec: {
						input: () => {
							throw new Error("input codec must not be instantiated on completed-task replay");
						},
						output: () => ({
							encode: async (payload) => ({ def: payload as string }),
							decode: async (payload) => (payload as { def: string }).def,
						}),
					},
				});

				expect(await sendEmail.start(run, input)).toBe(output);
				expect(handlerCalls).toBe(0);
			}));

		test("throws CodecInitFailedError without running the handler when the task definition output codec factory throws on start", () =>
			withFakeClient(async (client) => {
				const initError = new Error("output factory failed");
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				let handlerCalls = 0;
				const sendEmail = task({
					name: "send-email",
					handler: async (to: string): Promise<string> => {
						handlerCalls++;
						return `Sent to ${to}`;
					},
					codec: {
						output: () => {
							throw initError;
						},
					},
				});

				const starting = sendEmail.start(run, "info@aiki.run");
				await expect(starting).rejects.toBeInstanceOf(CodecInitFailedError);
				await expect(starting).rejects.toMatchObject({ cause: initError });
				expect(handlerCalls).toBe(0);
			}));

		test("throws CodecInitFailedError without running the handler when the task definition output codec factory throws on retry", () =>
			withFakeClient(async (client) => {
				const initError = new Error("output factory failed");
				const input = "info@aiki.run";
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: "send-email", referenceId: inputHash });
				const runningTaskInfo = runningTaskInfoFactory.build({ name: "send-email", attempts: 1 });
				const runRecord = runningWorkflowRunRecordFactory.build({
					tasks: { [address]: [runningTaskInfo] },
				});
				const run = createTestWorkflowRun(client, runRecord);

				let handlerCalls = 0;
				const sendEmail = task({
					name: "send-email",
					handler: async (to: string): Promise<string> => {
						handlerCalls++;
						return `Sent to ${to}`;
					},
					codec: {
						output: () => {
							throw initError;
						},
					},
				});

				const starting = sendEmail.start(run, input);
				await expect(starting).rejects.toBeInstanceOf(CodecInitFailedError);
				await expect(starting).rejects.toMatchObject({ cause: initError });
				expect(handlerCalls).toBe(0);
			}));

		test("throws CodecInitFailedError when the task definition output codec factory throws when replaying a completed task", () =>
			withFakeClient(async (client) => {
				const initError = new Error("output factory failed");
				const input = { to: "info@aiki.run" };
				const storedOutput = asOpaquePayload({ def: "previously-sent" });
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: "send-email", referenceId: inputHash });
				const recordedTask = completedTaskInfoFactory.build({
					name: "send-email",
					state: { output: storedOutput, definitionOutputCodecApplied: true },
				});
				const runRecord = runningWorkflowRunRecordFactory.build({
					tasks: { [address]: [recordedTask] },
				});
				const run = createTestWorkflowRun(client, runRecord);

				let handlerCalls = 0;
				const sendEmail = task<{ to: string }, string, never, { def: string }>({
					name: "send-email",
					handler: async () => {
						handlerCalls++;
						return "freshly-sent";
					},
					codec: {
						output: () => {
							throw initError;
						},
					},
				});

				const starting = sendEmail.start(run, input);
				await expect(starting).rejects.toBeInstanceOf(CodecInitFailedError);
				await expect(starting).rejects.toMatchObject({ cause: initError });
				expect(handlerCalls).toBe(0);
			}));

		test("does not apply the workflow definition codec to task input or output", () =>
			withFakeClient(async (client) => {
				const input = "info@aiki.run";
				const output = "Sent to info@aiki.run";
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord, {
					definitionCodec: {
						input: {
							encode: async () => {
								throw new Error("definition input codec must not run for tasks");
							},
							decode: async () => {
								throw new Error("definition input codec must not run for tasks");
							},
						},
						output: {
							encode: async () => {
								throw new Error("definition output codec must not run for tasks");
							},
							decode: async () => {
								throw new Error("definition output codec must not run for tasks");
							},
						},
					},
				});

				const sendEmail = task({
					name: "send-email",
					handler: async (to: string): Promise<string> => `Sent to ${to}`,
				});

				const inputHash = hashInput(input);
				const runningTaskInfo = runningTaskInfoFactory.build({ name: sendEmail.name });
				const completedTaskInfo = completedTaskInfoFactory.build({
					id: runningTaskInfo.id,
					name: sendEmail.name,
					state: { output: asOpaquePayload(output) },
				});

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(input),
							inputHash,
							taskName: sendEmail.name,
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
							state: completedTaskInfo.state,
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: completedTaskInfo }
					);

				expect(await sendEmail.start(run, input)).toBe(output);
			}));

		test("does not apply the workflow definition codec when replaying a completed task", () =>
			withFakeClient(async (client) => {
				const input = { to: "info@aiki.run" };
				const output = "previously-sent";
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: "send-email", referenceId: inputHash });
				const recordedTask = completedTaskInfoFactory.build({
					name: "send-email",
					state: { output: asOpaquePayload(output) },
				});
				const runRecord = runningWorkflowRunRecordFactory.build({
					tasks: { [address]: [recordedTask] },
				});
				const run = createTestWorkflowRun(client, runRecord, {
					definitionCodec: {
						input: {
							encode: async () => {
								throw new Error("definition input codec must not run for tasks");
							},
							decode: async () => {
								throw new Error("definition input codec must not run for tasks");
							},
						},
						output: {
							encode: async () => {
								throw new Error("definition output codec must not run for tasks");
							},
							decode: async () => {
								throw new Error("definition output codec must not run for tasks");
							},
						},
					},
				});

				let handlerCalls = 0;
				const sendEmail = task<{ to: string }, string>({
					name: "send-email",
					handler: async () => {
						handlerCalls++;
						return "freshly-sent";
					},
				});

				expect(await sendEmail.start(run, input)).toBe(output);
				expect(handlerCalls).toBe(0);
			}));

		test("does not apply the workflow definition codec when completing a retried task", () =>
			withFakeClient(async (client) => {
				const input = { cardId: "card-1" };
				const output = "charged";
				const retry = { type: "fixed", maxAttempts: 3, delayMs: 60_000 } as const;
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: "charge-card", referenceId: inputHash });
				const awaitingRetryTaskInfo = awaitingRetryTaskInfoFactory.build({
					name: "charge-card",
					options: { retry },
					state: { nextAttemptAt: 1 },
				});
				const runRecord = runningWorkflowRunRecordFactory.build({
					tasks: { [address]: [awaitingRetryTaskInfo] },
				});
				const run = createTestWorkflowRun(client, runRecord, {
					definitionCodec: {
						input: {
							encode: async () => {
								throw new Error("definition input codec must not run for tasks");
							},
							decode: async () => {
								throw new Error("definition input codec must not run for tasks");
							},
						},
						output: {
							encode: async () => {
								throw new Error("definition output codec must not run for tasks");
							},
							decode: async () => {
								throw new Error("definition output codec must not run for tasks");
							},
						},
					},
				});

				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => output,
				});

				const retriedTaskInfo = runningTaskInfoFactory.build({
					id: awaitingRetryTaskInfo.id,
					name: chargeCard.name,
					attempts: 2,
				});
				client.api.task.transitionStateV1
					.once(
						{
							type: "retry",
							id: awaitingRetryTaskInfo.id,
							attempts: 2,
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 1,
						},
						{ taskInfo: retriedTaskInfo }
					)
					.once(
						{
							id: awaitingRetryTaskInfo.id,
							attempts: 2,
							state: { status: "completed", output: asOpaquePayload(output), definitionOutputCodecApplied: false },
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{
							taskInfo: completedTaskInfoFactory.build({
								id: awaitingRetryTaskInfo.id,
								name: chargeCard.name,
								attempts: 2,
								state: { output: asOpaquePayload(output) },
							}),
						}
					);

				expect(await chargeCard.start(run, input)).toBe(output);
			}));

		test("encodes the retried task's output through the task definition codec then the client codec", () =>
			withFakeClient(async (client) => {
				const input = { cardId: "card-1" };
				const output = "charged";
				const storedOutput = asOpaquePayload({ client: { def: output } });
				const retry = { type: "fixed", maxAttempts: 3, delayMs: 60_000 } as const;
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: "charge-card", referenceId: inputHash });
				const awaitingRetryTaskInfo = awaitingRetryTaskInfoFactory.build({
					name: "charge-card",
					options: { retry },
					state: { nextAttemptAt: 1 },
				});
				client[INTERNAL].codec = {
					encode: async (payload) => {
						expect(payload).toEqual({ def: output });
						return { client: payload };
					},
					decode: async (payload) => payload,
				};
				const runRecord = runningWorkflowRunRecordFactory.build({
					clientCodecApplied: true,
					tasks: { [address]: [awaitingRetryTaskInfo] },
				});
				const run = createTestWorkflowRun(client, runRecord);

				const chargeCard = task<{ cardId: string }, string, never, { def: string }>({
					name: "charge-card",
					handler: async () => output,
					codec: {
						output: () => ({
							encode: async (payload) => {
								expect(payload).toBe(output);
								return { def: payload as string };
							},
							decode: async (payload) => (payload as { def: string }).def,
						}),
					},
				});

				const retriedTaskInfo = runningTaskInfoFactory.build({
					id: awaitingRetryTaskInfo.id,
					name: chargeCard.name,
					attempts: 2,
				});
				client.api.task.transitionStateV1
					.once(
						{
							type: "retry",
							id: awaitingRetryTaskInfo.id,
							attempts: 2,
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 1,
						},
						{ taskInfo: retriedTaskInfo }
					)
					.once(
						{
							id: awaitingRetryTaskInfo.id,
							attempts: 2,
							state: {
								status: "completed",
								output: storedOutput,
								definitionOutputCodecApplied: true,
							},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{
							taskInfo: completedTaskInfoFactory.build({
								id: awaitingRetryTaskInfo.id,
								name: chargeCard.name,
								attempts: 2,
								state: { output: storedOutput, definitionOutputCodecApplied: true },
							}),
						}
					);

				expect(await chargeCard.start(run, input)).toBe(output);
			}));

		test("retries in-memory when the delay is within the max inline wait, recording no extra transition", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord, { maxInlineWaitMs: 10 });

				const retry = { type: "fixed", maxAttempts: 2, delayMs: 1 } as const;
				let handlerCalls = 0;
				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => {
						handlerCalls++;
						if (handlerCalls === 1) {
							throw new Error("transient");
						}
						return "charged";
					},
					retry,
				});

				const input = { cardId: "card-1" };
				const inputHash = hashInput(input);
				const output = "charged";

				const runningTaskInfo = runningTaskInfoFactory.build({ name: chargeCard.name });
				const completedTaskInfo = completedTaskInfoFactory.build({
					id: runningTaskInfo.id,
					name: chargeCard.name,
					attempts: 2,
					state: { output: asOpaquePayload(output) },
				});

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(input),
							inputHash,
							taskName: chargeCard.name,
							options: { retry },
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
							attempts: 2,
							state: completedTaskInfo.state,
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: completedTaskInfo }
					);

				expect(await chargeCard.start(run, input)).toBe(output);
				expect(handlerCalls).toBe(2);
			}));

		test("persists awaiting_retry and suspends when the delay exceeds the max inline wait", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord, { maxInlineWaitMs: 0 });

				const retry = { type: "fixed", maxAttempts: 2, delayMs: 1_000 } as const;
				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => {
						throw new Error("down");
					},
					retry,
				});

				const input = { cardId: "card-1" };
				const inputHash = hashInput(input);
				const runningTaskInfo = runningTaskInfoFactory.build({ name: chargeCard.name });

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(input),
							inputHash,
							taskName: chargeCard.name,
							options: { retry },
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
								status: "awaiting_retry",
								error: expect.objectContaining({ message: "down" }),
								nextAttemptInMs: 1_000,
							},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: runningTaskInfo }
					);

				await expect(chargeCard.start(run, input)).rejects.toBeInstanceOf(WorkflowRunSuspendedError);
			}));

		test("ends the execution when the task suspends for a retry", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord, { maxInlineWaitMs: 0 });

				const retry = { type: "fixed", maxAttempts: 2, delayMs: 1_000 } as const;
				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => {
						throw new Error("down");
					},
					retry,
				});

				const input = { cardId: "card-1" };
				const inputHash = hashInput(input);
				const runningTaskInfo = runningTaskInfoFactory.build({ name: chargeCard.name });

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(input),
							inputHash,
							taskName: chargeCard.name,
							options: { retry },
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
								status: "awaiting_retry",
								error: expect.objectContaining({ message: "down" }),
								nextAttemptInMs: 1_000,
							},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: runningTaskInfo }
					);

				await expect(chargeCard.start(run, input)).rejects.toBeInstanceOf(WorkflowRunSuspendedError);

				expect(() => run[INTERNAL].handle[INTERNAL].assertExecutionAllowed()).toThrow(WorkflowRunSuspendedError);
			}));

		test("retries a due replayed task with the strategy from its stored options", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();

				const retry = { type: "fixed", maxAttempts: 3, delayMs: 60_000 } as const;
				let handlerCalls = 0;
				// The definition carries no retry; the stored options are what allow this retry.
				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => {
						handlerCalls++;
						return "charged";
					},
				});

				const input = { cardId: "card-1" };
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: chargeCard.name, referenceId: inputHash });
				const awaitingRetryTaskInfo = awaitingRetryTaskInfoFactory.build({
					name: chargeCard.name,
					options: { retry },
					state: { nextAttemptAt: 1 },
				});
				const recordWithTask = { ...runRecord, tasks: { [address]: [awaitingRetryTaskInfo] } };
				const run = createTestWorkflowRun(client, recordWithTask);

				const retriedTaskInfo = runningTaskInfoFactory.build({
					id: awaitingRetryTaskInfo.id,
					name: chargeCard.name,
					attempts: 2,
				});
				client.api.task.transitionStateV1
					.once(
						{
							type: "retry",
							id: awaitingRetryTaskInfo.id,
							attempts: 2,
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 1,
						},
						{ taskInfo: retriedTaskInfo }
					)
					.once(
						{
							id: awaitingRetryTaskInfo.id,
							attempts: 2,
							state: { status: "completed", output: asOpaquePayload("charged"), definitionOutputCodecApplied: false },
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{
							taskInfo: completedTaskInfoFactory.build({
								id: awaitingRetryTaskInfo.id,
								name: chargeCard.name,
								attempts: 2,
								state: { output: asOpaquePayload("charged") },
							}),
						}
					);

				expect(await chargeCard.start(run, input)).toBe("charged");
				expect(handlerCalls).toBe(1);
			}));

		test("suspends without a request when a replayed task's retry is not due", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();

				const retry = { type: "fixed", maxAttempts: 3, delayMs: 60_000 } as const;
				let handlerCalls = 0;
				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => {
						handlerCalls++;
						return "charged";
					},
					retry,
				});

				const input = { cardId: "card-1" };
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: chargeCard.name, referenceId: inputHash });
				// The clock cannot be pinned in unit tests (files run concurrently), so "not due"
				// is a deadline a day out — far beyond the lifetime of a test run.
				const awaitingRetryTaskInfo = awaitingRetryTaskInfoFactory.build({
					name: chargeCard.name,
					options: { retry },
					state: { nextAttemptAt: Date.now() + 24 * 60 * 60 * 1000 },
				});
				const recordWithTask = { ...runRecord, tasks: { [address]: [awaitingRetryTaskInfo] } };
				const run = createTestWorkflowRun(client, recordWithTask, { maxInlineWaitMs: 0 });

				await expect(chargeCard.start(run, input)).rejects.toBeInstanceOf(WorkflowRunSuspendedError);
				expect(handlerCalls).toBe(0);
			}));

		test("retries in process when the remaining wait is within the max inline wait", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();

				const retry = { type: "fixed", maxAttempts: 3, delayMs: 60_000 } as const;
				let handlerCalls = 0;
				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => {
						handlerCalls++;
						return "charged";
					},
					retry,
				});

				const input = { cardId: "card-1" };
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: chargeCard.name, referenceId: inputHash });
				// The max inline wait admits every remaining wait, so the branch is decided by
				// configuration; the deadline sits a few milliseconds out only to keep the
				// in-process wait short.
				const awaitingRetryTaskInfo = awaitingRetryTaskInfoFactory.build({
					name: chargeCard.name,
					options: { retry },
					state: { nextAttemptAt: Date.now() + 5 },
				});
				const recordWithTask = { ...runRecord, tasks: { [address]: [awaitingRetryTaskInfo] } };
				const run = createTestWorkflowRun(client, recordWithTask, { maxInlineWaitMs: Number.MAX_SAFE_INTEGER });

				const retriedTaskInfo = runningTaskInfoFactory.build({
					id: awaitingRetryTaskInfo.id,
					name: chargeCard.name,
					attempts: 2,
				});
				client.api.task.transitionStateV1
					.once(
						{
							type: "retry",
							id: awaitingRetryTaskInfo.id,
							attempts: 2,
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 1,
						},
						{ taskInfo: retriedTaskInfo }
					)
					.once(
						{
							id: awaitingRetryTaskInfo.id,
							attempts: 2,
							state: { status: "completed", output: asOpaquePayload("charged"), definitionOutputCodecApplied: false },
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{
							taskInfo: completedTaskInfoFactory.build({
								id: awaitingRetryTaskInfo.id,
								name: chargeCard.name,
								attempts: 2,
								state: { output: asOpaquePayload("charged") },
							}),
						}
					);

				expect(await chargeCard.start(run, input)).toBe("charged");
				expect(handlerCalls).toBe(1);
			}));

		test("runs a task again after an interrupted attempt, even when it has no retry", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();

				let handlerCalls = 0;
				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => {
						handlerCalls++;
						return "charged";
					},
				});

				const input = { cardId: "card-1" };
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: chargeCard.name, referenceId: inputHash });
				const runningTaskInfo = runningTaskInfoFactory.build({ name: chargeCard.name, attempts: 1 });
				const recordWithTask = { ...runRecord, tasks: { [address]: [runningTaskInfo] } };
				const run = createTestWorkflowRun(client, recordWithTask);

				client.api.task.transitionStateV1
					.once(
						{
							type: "retry",
							id: runningTaskInfo.id,
							attempts: 1,
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 1,
						},
						{ taskInfo: runningTaskInfo }
					)
					.once(
						{
							id: runningTaskInfo.id,
							attempts: 1,
							state: { status: "completed", output: asOpaquePayload("charged"), definitionOutputCodecApplied: false },
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{
							taskInfo: completedTaskInfoFactory.build({
								id: runningTaskInfo.id,
								name: chargeCard.name,
								attempts: 1,
								state: { output: asOpaquePayload("charged") },
							}),
						}
					);

				expect(await chargeCard.start(run, input)).toBe("charged");
				expect(handlerCalls).toBe(1);
			}));

		test("does not use up a retry when an attempt is interrupted", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();

				const retry = { type: "fixed", maxAttempts: 2, delayMs: 60_000 } as const;
				let handlerCalls = 0;
				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => {
						handlerCalls++;
						return "charged";
					},
					retry,
				});

				const input = { cardId: "card-1" };
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: chargeCard.name, referenceId: inputHash });
				const runningTaskInfo = runningTaskInfoFactory.build({
					name: chargeCard.name,
					options: { retry },
					attempts: 2,
				});
				const recordWithTask = { ...runRecord, tasks: { [address]: [runningTaskInfo] } };
				const run = createTestWorkflowRun(client, recordWithTask);

				client.api.task.transitionStateV1
					.once(
						{
							type: "retry",
							id: runningTaskInfo.id,
							attempts: 2,
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 1,
						},
						{ taskInfo: runningTaskInfo }
					)
					.once(
						{
							id: runningTaskInfo.id,
							attempts: 2,
							state: { status: "completed", output: asOpaquePayload("charged"), definitionOutputCodecApplied: false },
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{
							taskInfo: completedTaskInfoFactory.build({
								id: runningTaskInfo.id,
								name: chargeCard.name,
								attempts: 2,
								state: { output: asOpaquePayload("charged") },
							}),
						}
					);

				expect(await chargeCard.start(run, input)).toBe("charged");
				expect(handlerCalls).toBe(1);
			}));

		test("fails the task and throws TaskFailedError when there is no retry budget", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => {
						throw new Error("declined");
					},
				});

				const input = { cardId: "card-1" };
				const inputHash = hashInput(input);
				const runningTaskInfo = runningTaskInfoFactory.build({ name: chargeCard.name });

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(input),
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

				await expect(chargeCard.start(run, input)).rejects.toBeInstanceOf(TaskFailedError);
			}));

		test("leaves the execution going when the task fails", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => {
						throw new Error("declined");
					},
				});

				const input = { cardId: "card-1" };
				const inputHash = hashInput(input);
				const runningTaskInfo = runningTaskInfoFactory.build({ name: chargeCard.name });

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(input),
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

				await expect(chargeCard.start(run, input)).rejects.toBeInstanceOf(TaskFailedError);

				expect(() => run[INTERNAL].handle[INTERNAL].assertExecutionAllowed()).not.toThrow();
			}));

		test("records the task's result when the execution ends while its handler is running", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				const handlerStarted = createBinaryLatch();
				const finishHandler = createBinaryLatch();
				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => {
						handlerStarted.signal();
						await finishHandler.wait();
						return "charged";
					},
				});

				const input = { cardId: "card-1" };
				const inputHash = hashInput(input);
				const runningTaskInfo = runningTaskInfoFactory.build({ name: chargeCard.name });
				const completedTaskInfo = completedTaskInfoFactory.build({
					id: runningTaskInfo.id,
					name: chargeCard.name,
					state: { output: asOpaquePayload("charged") },
				});

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(input),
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
							state: completedTaskInfo.state,
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: completedTaskInfo }
					);

				const charging = chargeCard.start(run, input);
				await handlerStarted.wait();
				const suspension = new WorkflowRunSuspendedError(runRecord.id as WorkflowRunId);
				await expect(run[INTERNAL].handle[INTERNAL].executeIfAllowed(() => Promise.reject(suspension))).rejects.toBe(
					suspension
				);
				finishHandler.signal();

				expect(await charging).toBe("charged");
			}));

		test("fails the task and throws TaskFailedError when the server rejects the retry as invalid", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord, { maxInlineWaitMs: 0 });

				const retry = { type: "fixed", maxAttempts: 2, delayMs: 1_000 } as const;
				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => {
						throw new Error("down");
					},
					retry,
				});

				const input = { cardId: "card-1" };
				const inputHash = hashInput(input);
				const runningTaskInfo = runningTaskInfoFactory.build({ name: chargeCard.name });

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(input),
							inputHash,
							taskName: chargeCard.name,
							options: { retry },
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							callOrdinal: 0,
							sequence: 1,
						},
						{ taskInfo: runningTaskInfo }
					)
					.rejectsOnce(
						{
							id: runningTaskInfo.id,
							attempts: 1,
							state: {
								status: "awaiting_retry",
								error: expect.objectContaining({ message: "down" }),
								nextAttemptInMs: 1_000,
							},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ code: "BAD_REQUEST", status: 400 }
					)
					.once(
						{
							id: runningTaskInfo.id,
							attempts: 1,
							state: {
								status: "failed",
								error: expect.objectContaining({ message: "down" }),
							},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 3,
						},
						{ taskInfo: runningTaskInfo }
					);

				await expect(chargeCard.start(run, input)).rejects.toBeInstanceOf(TaskFailedError);
			}));

		test("does not re-run the handler when completing the task fails", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				// The max inline wait admits the retry delay, so a failed completion counted as a failed
				// attempt would run the handler again in process.
				const run = createTestWorkflowRun(client, runRecord, { maxInlineWaitMs: Number.MAX_SAFE_INTEGER });

				const retry = { type: "fixed", maxAttempts: 3, delayMs: 1 } as const;
				let handlerCalls = 0;
				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => {
						handlerCalls++;
						return "charged";
					},
					retry,
				});

				const input = { cardId: "card-1" };
				const inputHash = hashInput(input);
				const runningTaskInfo = runningTaskInfoFactory.build({ name: chargeCard.name });

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(input),
							inputHash,
							taskName: chargeCard.name,
							options: { retry },
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							callOrdinal: 0,
							sequence: 1,
						},
						{ taskInfo: runningTaskInfo }
					)
					.rejectsOnce(
						{
							id: runningTaskInfo.id,
							attempts: 1,
							state: { status: "completed", output: asOpaquePayload("charged"), definitionOutputCodecApplied: false },
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						new Error("server unavailable")
					);

				await expect(chargeCard.start(run, input)).rejects.toBeInstanceOf(WorkflowRunStateUnknownError);
				expect(handlerCalls).toBe(1);
			}));

		test("does not re-run the handler when persisting awaiting_retry fails", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord, { maxInlineWaitMs: 0 });

				const retry = { type: "fixed", maxAttempts: 3, delayMs: 1_000 } as const;
				let handlerCalls = 0;
				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => {
						handlerCalls++;
						throw new Error("down");
					},
					retry,
				});

				const input = { cardId: "card-1" };
				const inputHash = hashInput(input);
				const runningTaskInfo = runningTaskInfoFactory.build({ name: chargeCard.name });

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(input),
							inputHash,
							taskName: chargeCard.name,
							options: { retry },
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							callOrdinal: 0,
							sequence: 1,
						},
						{ taskInfo: runningTaskInfo }
					)
					.rejectsOnce(
						{
							id: runningTaskInfo.id,
							attempts: 1,
							state: {
								status: "awaiting_retry",
								error: expect.objectContaining({ message: "down" }),
								nextAttemptInMs: 1_000,
							},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						new Error("server unavailable")
					);

				await expect(chargeCard.start(run, input)).rejects.toBeInstanceOf(WorkflowRunStateUnknownError);
				expect(handlerCalls).toBe(1);
			}));

		test("replays a completed task from history without touching the client", () =>
			withFakeClient(async (client) => {
				let handlerCalls = 0;
				const sendEmail = task<{ to: string }, string>({
					name: "send-email",
					handler: async () => {
						handlerCalls++;
						return "freshly-sent";
					},
				});

				const input = { to: "info@aiki.run" };
				const output = "previously-sent";

				const inputHash = hashInput(input);
				const address = getCompositeId({ name: sendEmail.name, referenceId: inputHash });
				const recordedTask = completedTaskInfoFactory.build({
					name: sendEmail.name,
					state: { output: asOpaquePayload(output) },
				});
				const runRecord = runningWorkflowRunRecordFactory.build({
					tasks: { [address]: [recordedTask] },
				});
				const run = createTestWorkflowRun(client, runRecord);

				expect(await sendEmail.start(run, input)).toBe(output);
				expect(handlerCalls).toBe(0);
			}));

		test("decodes recorded output when replaying a completed task", () =>
			withFakeClient(async (client) => {
				const encodedOutput = asOpaquePayload({ encoded: true });
				const decodedOutput = "previously-sent";
				client[INTERNAL].codec = {
					encode: async (payload) => payload,
					decode: async (payload) => {
						expect(payload).toEqual(encodedOutput);
						return decodedOutput;
					},
				};

				let handlerCalls = 0;
				const sendEmail = task<{ to: string }, string>({
					name: "send-email",
					handler: async () => {
						handlerCalls++;
						return "freshly-sent";
					},
				});

				const input = { to: "info@aiki.run" };
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: sendEmail.name, referenceId: inputHash });
				const recordedTask = completedTaskInfoFactory.build({
					name: sendEmail.name,
					state: { output: encodedOutput },
				});
				const runRecord = runningWorkflowRunRecordFactory.build({
					clientCodecApplied: true,
					tasks: { [address]: [recordedTask] },
				});
				const run = createTestWorkflowRun(client, runRecord);

				expect(await sendEmail.start(run, input)).toBe(decodedOutput);
				expect(handlerCalls).toBe(0);
			}));

		test("returns the recorded output on replay without re-applying the output schema validation", () =>
			withFakeClient(async (client) => {
				const appendBang: StandardSchemaV1<string> = {
					"~standard": {
						version: 1,
						vendor: "test",
						validate: (value) => ({ value: `${String(value)}!` }),
					},
				};
				let handlerCalls = 0;
				const sendEmail = task<{ to: string }, string>({
					name: "send-email",
					handler: async () => {
						handlerCalls++;
						return "freshly-sent";
					},
					schema: { output: appendBang },
				});

				const input = { to: "info@aiki.run" };
				const recordedOutput = "recorded!";

				const inputHash = hashInput(input);
				const address = getCompositeId({ name: sendEmail.name, referenceId: inputHash });
				const recordedTask = completedTaskInfoFactory.build({
					name: sendEmail.name,
					state: { output: asOpaquePayload(recordedOutput) },
				});
				const runRecord = runningWorkflowRunRecordFactory.build({
					tasks: { [address]: [recordedTask] },
				});
				const run = createTestWorkflowRun(client, runRecord);

				expect(await sendEmail.start(run, input)).toBe(recordedOutput);
				expect(handlerCalls).toBe(0);
			}));

		test("fails the run and throws WorkflowRunFailedError when the input schema rejects", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				const alwaysInvalid: StandardSchemaV1<string> = {
					"~standard": {
						version: 1,
						vendor: "test",
						validate: () => ({ issues: [{ message: "invalid input" }] }),
					},
				};
				const validateInput = task<string, string>({
					name: "validate-input",
					handler: async (value) => value,
					schema: { input: alwaysInvalid },
				});

				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: runRecord.id,
						state: expect.objectContaining({ status: "failed", cause: "self" }),
						expectedRevision: runRecord.revision,
					},
					{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
				);

				await expect(validateInput.start(run, "anything")).rejects.toBeInstanceOf(WorkflowRunFailedError);
			}));

		test("fails the task and the run without a retry when the output schema rejects", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				// The max inline wait admits the retry delay, so a rejected output counted as a failed attempt
				// would run the handler again in process.
				const run = createTestWorkflowRun(client, runRecord, { maxInlineWaitMs: Number.MAX_SAFE_INTEGER });

				const alwaysInvalid: StandardSchemaV1<string> = {
					"~standard": {
						version: 1,
						vendor: "test",
						validate: () => ({ issues: [{ message: "invalid output" }] }),
					},
				};
				const retry = { type: "fixed", maxAttempts: 3, delayMs: 1 } as const;
				let handlerCalls = 0;
				const sendEmail = task<{ to: string }, string>({
					name: "send-email",
					handler: async () => {
						handlerCalls++;
						return "sent";
					},
					schema: { output: alwaysInvalid },
					retry,
				});

				const input = { to: "info@aiki.run" };
				const runningTaskInfo = runningTaskInfoFactory.build({ name: sendEmail.name });
				const failedTaskState = {
					status: "failed",
					error: { name: "SchemaValidationError", message: JSON.stringify([{ message: "invalid output" }]) },
				} as const;

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(input),
							inputHash: hashInput(input),
							taskName: sendEmail.name,
							options: { retry },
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
							state: failedTaskState,
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{
							taskInfo: failedTaskInfoFactory.build({
								id: runningTaskInfo.id,
								name: sendEmail.name,
								state: failedTaskState,
							}),
						}
					);
				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: runRecord.id,
						state: { status: "failed", cause: "task", taskId: runningTaskInfo.id },
						expectedRevision: runRecord.revision,
					},
					{
						revision: runRecord.revision + 1,
						state: { status: "failed", cause: "task", taskId: runningTaskInfo.id },
						attempts: runRecord.attempts,
					}
				);

				await expect(sendEmail.start(run, input)).rejects.toBeInstanceOf(WorkflowRunFailedError);
				expect(handlerCalls).toBe(1);
			}));

		test("does not re-run the handler when failing the task for a rejected output gets no response", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				// The max inline wait admits the retry delay, so an unanswered request counted as a failed
				// attempt would run the handler again in process.
				const run = createTestWorkflowRun(client, runRecord, { maxInlineWaitMs: Number.MAX_SAFE_INTEGER });

				const alwaysInvalid: StandardSchemaV1<string> = {
					"~standard": {
						version: 1,
						vendor: "test",
						validate: () => ({ issues: [{ message: "invalid output" }] }),
					},
				};
				const retry = { type: "fixed", maxAttempts: 3, delayMs: 1 } as const;
				let handlerCalls = 0;
				const sendEmail = task<{ to: string }, string>({
					name: "send-email",
					handler: async () => {
						handlerCalls++;
						return "sent";
					},
					schema: { output: alwaysInvalid },
					retry,
				});

				const input = { to: "info@aiki.run" };
				const runningTaskInfo = runningTaskInfoFactory.build({ name: sendEmail.name });
				const failedTaskState = {
					status: "failed",
					error: { name: "SchemaValidationError", message: JSON.stringify([{ message: "invalid output" }]) },
				} as const;

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(input),
							inputHash: hashInput(input),
							taskName: sendEmail.name,
							options: { retry },
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							callOrdinal: 0,
							sequence: 1,
						},
						{ taskInfo: runningTaskInfo }
					)
					.rejectsOnce(
						{
							id: runningTaskInfo.id,
							attempts: 1,
							state: failedTaskState,
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						new Error("fetch failed")
					);

				await expect(sendEmail.start(run, input)).rejects.toBeInstanceOf(WorkflowRunStateUnknownError);
				expect(handlerCalls).toBe(1);
			}));

		test("does not re-run the handler when failing the run for a rejected output gets no response", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				// The max inline wait admits the retry delay, so an unanswered request counted as a failed
				// attempt would run the handler again in process.
				const run = createTestWorkflowRun(client, runRecord, { maxInlineWaitMs: Number.MAX_SAFE_INTEGER });

				const alwaysInvalid: StandardSchemaV1<string> = {
					"~standard": {
						version: 1,
						vendor: "test",
						validate: () => ({ issues: [{ message: "invalid output" }] }),
					},
				};
				const retry = { type: "fixed", maxAttempts: 3, delayMs: 1 } as const;
				let handlerCalls = 0;
				const sendEmail = task<{ to: string }, string>({
					name: "send-email",
					handler: async () => {
						handlerCalls++;
						return "sent";
					},
					schema: { output: alwaysInvalid },
					retry,
				});

				const input = { to: "info@aiki.run" };
				const runningTaskInfo = runningTaskInfoFactory.build({ name: sendEmail.name });
				const failedTaskState = {
					status: "failed",
					error: { name: "SchemaValidationError", message: JSON.stringify([{ message: "invalid output" }]) },
				} as const;

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(input),
							inputHash: hashInput(input),
							taskName: sendEmail.name,
							options: { retry },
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
							state: failedTaskState,
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{
							taskInfo: failedTaskInfoFactory.build({
								id: runningTaskInfo.id,
								name: sendEmail.name,
								state: failedTaskState,
							}),
						}
					);
				client.api.workflowRun.transitionStateV1.rejectsOnce(
					{
						type: "optimistic",
						id: runRecord.id,
						state: { status: "failed", cause: "task", taskId: runningTaskInfo.id },
						expectedRevision: runRecord.revision,
					},
					new Error("fetch failed")
				);

				await expect(sendEmail.start(run, input)).rejects.toBeInstanceOf(WorkflowRunStateUnknownError);
				expect(handlerCalls).toBe(1);
			}));

		test("replays a failed task from history as TaskFailedError without touching the client", () =>
			withFakeClient(async (client) => {
				let handlerCalls = 0;
				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => {
						handlerCalls++;
						return "charged";
					},
				});

				const input = { cardId: "card-1" };
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: chargeCard.name, referenceId: inputHash });
				const failedTask = failedTaskInfoFactory.build({ name: chargeCard.name });
				const runRecord = runningWorkflowRunRecordFactory.build({
					tasks: { [address]: [failedTask] },
				});
				const run = createTestWorkflowRun(client, runRecord);

				await expect(chargeCard.start(run, input)).rejects.toBeInstanceOf(TaskFailedError);
				expect(handlerCalls).toBe(0);
			}));

		test("fails the run with NonDeterminismError naming both input hashes when a task's input changed", () =>
			withFakeClient(async (client) => {
				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => "charged",
				});

				const runRecord = runningWorkflowRunRecordFactory.build({
					tasks: {
						"charge-card:aaaaaaaa8d04e7aa": [
							completedTaskInfoFactory.build({ name: "charge-card", inputHash: "aaaaaaaa8d04e7aa" }),
						],
					},
				});
				const run = createTestWorkflowRun(client, runRecord);

				const message = `Replay divergence for workflow run ${runRecord.id}: the code called task "charge-card" (input 517b8361), but the next unused entries are task "charge-card" (input 8d04e7aa)`;
				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: runRecord.id,
						state: {
							status: "failed",
							cause: "self",
							error: expect.objectContaining({ name: "NonDeterminismError", message }),
						},
						expectedRevision: runRecord.revision,
					},
					{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
				);

				await expect(chargeCard.start(run, { cardId: "card-1" })).rejects.toBeInstanceOf(NonDeterminismError);
			}));

		test("logs the same divergence error the run saves", () =>
			withFakeClient(async (client) => {
				const chargeCard = task<{ cardId: string }, string>({
					name: "charge-card",
					handler: async () => "charged",
				});

				const runRecord = runningWorkflowRunRecordFactory.build({
					tasks: {
						"charge-card:aaaaaaaa8d04e7aa": [
							completedTaskInfoFactory.build({ name: "charge-card", inputHash: "aaaaaaaa8d04e7aa" }),
						],
					},
				});
				const run = createTestWorkflowRun(client, runRecord);
				const errorLog = vi.spyOn(client.logger, "error");

				const message = `Replay divergence for workflow run ${runRecord.id}: the code called task "charge-card" (input 517b8361), but the next unused entries are task "charge-card" (input 8d04e7aa)`;
				client.api.workflowRun.transitionStateV1.once(
					{
						type: "optimistic",
						id: runRecord.id,
						state: {
							status: "failed",
							cause: "self",
							error: expect.objectContaining({ name: "NonDeterminismError", message }),
						},
						expectedRevision: runRecord.revision,
					},
					{ revision: runRecord.revision, state: runRecord.state, attempts: runRecord.attempts }
				);

				await expect(chargeCard.start(run, { cardId: "card-1" })).rejects.toBeInstanceOf(NonDeterminismError);

				expect(errorLog.mock.calls).toEqual([
					[
						"Replay divergence",
						{
							"aiki.taskName": "charge-card",
							"aiki.inputHash": hashInput({ cardId: "card-1" }),
							err: expect.objectContaining({ name: "NonDeterminismError", message }),
						},
					],
				]);
			}));

		for (const status of WORKFLOW_RUN_STATUSES) {
			if (status === "queued" || status === "running") {
				continue;
			}

			test(`throws WorkflowRunNotExecutableError when the run is ${status}`, () =>
				withFakeClient(async (client) => {
					const runRecord = { ...baseWorkflowRunRecordFactory.build(), state: workflowRunStateByStatus[status] };
					const run = createTestWorkflowRun(client, runRecord);

					let handlerCalls = 0;
					const sendEmail = task<{ to: string }, string>({
						name: "send-email",
						handler: async () => {
							handlerCalls++;
							return "sent";
						},
					});

					await expect(sendEmail.start(run, { to: "info@aiki.run" })).rejects.toBeInstanceOf(
						WorkflowRunNotExecutableError
					);
					expect(handlerCalls).toBe(0);
				}));
		}

		test("applies builder options to the create transition call", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				const sendEmail = task<{ to: string }, string>({
					name: "send-email",
					handler: async () => "sent",
				});

				const input = { to: "info@aiki.run" };
				const inputHash = hashInput(input);
				const output = "sent";
				const retry = { type: "fixed", maxAttempts: 3, delayMs: 1 } as const;

				const runningTaskInfo = runningTaskInfoFactory.build({ name: sendEmail.name });
				const completedTaskInfo = completedTaskInfoFactory.build({
					id: runningTaskInfo.id,
					name: sendEmail.name,
					state: { output: asOpaquePayload(output) },
				});

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(input),
							inputHash,
							taskName: sendEmail.name,
							options: { retry },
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
							state: completedTaskInfo.state,
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: completedTaskInfo }
					);

				expect(await sendEmail.with("retry", retry).start(run, input)).toBe(output);
			}));

		test("replays concurrent calls with the same name and input in call order when an async hasher finishes out of order", () =>
			withFakeClient(async (client) => {
				const input = "SKU-1";
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: "fetch-quote", referenceId: inputHash });
				const firstRecordedTask = completedTaskInfoFactory.build({
					name: "fetch-quote",
					inputHash,
					state: { output: asOpaquePayload("first-result") },
				});
				const secondRecordedTask = completedTaskInfoFactory.build({
					name: "fetch-quote",
					inputHash,
					state: { output: asOpaquePayload("second-result") },
				});
				const runRecord = runningWorkflowRunRecordFactory.build({
					tasks: { [address]: [firstRecordedTask, secondRecordedTask] },
				});

				const secondHashFinished = createBinaryLatch();
				let hashCalls = 0;
				const outOfOrderHasher: BoundHasher = async (value) => {
					const callNumber = ++hashCalls;
					if (callNumber === 1) {
						await secondHashFinished.wait();
					} else {
						secondHashFinished.signal();
					}
					return hashInput(value);
				};

				const run = createTestWorkflowRun(client, runRecord, { hasher: outOfOrderHasher });
				const fetchQuote = task({
					name: "fetch-quote",
					handler: async (_sku: string): Promise<string> => "unexpected-live-execution",
				});

				const results = await Promise.all([fetchQuote.start(run, input), fetchQuote.start(run, input)]);

				expect(results).toEqual(["first-result", "second-result"]);
			}));

		test("assigns callOrdinal in invocation order under Promise.all even when an async input codec finishes out of order", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);
				const input = "SKU-1";
				const inputHash = hashInput(input);
				const firstTaskInfo = runningTaskInfoFactory.build({ name: "fetch-quote" });
				const secondTaskInfo = runningTaskInfoFactory.build({ name: "fetch-quote" });

				const secondEncodeStarted = createBinaryLatch();
				let encodeCalls = 0;
				const fetchQuote = task<string, string, string>({
					name: "fetch-quote",
					handler: async () => "ok",
					codec: {
						input: () => ({
							encode: async (payload) => {
								const callNumber = ++encodeCalls;
								if (callNumber === 1) {
									await secondEncodeStarted.wait();
									return `encoded-first-${payload}`;
								}
								secondEncodeStarted.signal();
								return `encoded-second-${payload}`;
							},
							decode: async (payload) => payload as string,
						}),
					},
				});

				// Because Call 1 finishes encoding first, its create request arrives first with callOrdinal 1,
				// followed by Call 0 with callOrdinal 0.
				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload("encoded-second-SKU-1"),
							inputHash,
							taskName: fetchQuote.name,
							options: {},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							callOrdinal: 1,
							sequence: 1,
						},
						{ taskInfo: secondTaskInfo }
					)
					.once(
						{
							type: "create",
							input: asOpaquePayload("encoded-first-SKU-1"),
							inputHash,
							taskName: fetchQuote.name,
							options: {},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							callOrdinal: 0,
							sequence: 2,
						},
						{ taskInfo: firstTaskInfo }
					)
					.once(
						{
							id: secondTaskInfo.id,
							attempts: 1,
							state: { status: "completed", output: asOpaquePayload("ok"), definitionOutputCodecApplied: false },
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 3,
						},
						{ taskInfo: completedTaskInfoFactory.build({ id: secondTaskInfo.id, name: fetchQuote.name }) }
					)
					.once(
						{
							id: firstTaskInfo.id,
							attempts: 1,
							state: { status: "completed", output: asOpaquePayload("ok"), definitionOutputCodecApplied: false },
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 4,
						},
						{ taskInfo: completedTaskInfoFactory.build({ id: firstTaskInfo.id, name: fetchQuote.name }) }
					);

				const results = await Promise.all([fetchQuote.start(run, input), fetchQuote.start(run, input)]);
				expect(results).toEqual(["ok", "ok"]);
			}));

		test("starts callOrdinal from the run record's nextTaskCallOrdinal", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build({ nextTaskCallOrdinal: 5 });
				const run = createTestWorkflowRun(client, runRecord);
				const ping = task({ name: "ping", handler: async () => "pong" });
				const runningTaskInfo = runningTaskInfoFactory.build({ name: ping.name });

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: undefined,
							inputHash: hashInput(undefined),
							taskName: ping.name,
							options: {},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							callOrdinal: 5,
							sequence: 1,
						},
						{ taskInfo: runningTaskInfo }
					)
					.once(
						{
							id: runningTaskInfo.id,
							attempts: 1,
							state: { status: "completed", output: asOpaquePayload("pong"), definitionOutputCodecApplied: false },
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: completedTaskInfoFactory.build({ id: runningTaskInfo.id, name: ping.name }) }
					);

				expect(await ping.start(run)).toBe("pong");
			}));

		test("omits callOrdinal when the run record has no nextTaskCallOrdinal", () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build({ nextTaskCallOrdinal: undefined });
				const run = createTestWorkflowRun(client, runRecord);
				const ping = task({ name: "ping", handler: async () => "pong" });
				const runningTaskInfo = runningTaskInfoFactory.build({ name: ping.name });

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: undefined,
							inputHash: hashInput(undefined),
							taskName: ping.name,
							options: {},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 1,
						},
						{ taskInfo: runningTaskInfo }
					)
					.once(
						{
							id: runningTaskInfo.id,
							attempts: 1,
							state: { status: "completed", output: asOpaquePayload("pong"), definitionOutputCodecApplied: false },
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: completedTaskInfoFactory.build({ id: runningTaskInfo.id, name: ping.name }) }
					);

				expect(await ping.start(run)).toBe("pong");
			}));

		test("does not consume callOrdinal for replayed tasks", () =>
			withFakeClient(async (client) => {
				const recordedInput = "SKU-1";
				const recordedInputHash = hashInput(recordedInput);
				const recordedAddress = getCompositeId({ name: "fetch-quote", referenceId: recordedInputHash });
				const recordedTask = completedTaskInfoFactory.build({
					name: "fetch-quote",
					inputHash: recordedInputHash,
					state: { output: asOpaquePayload("recorded-result") },
				});
				const runRecord = runningWorkflowRunRecordFactory.build({
					tasks: { [recordedAddress]: [recordedTask] },
					nextTaskCallOrdinal: 1,
				});
				const run = createTestWorkflowRun(client, runRecord);

				const fetchQuote = task<string, string>({
					name: "fetch-quote",
					handler: async (input) => `live-${input}`,
				});
				const newInput = "SKU-2";
				const newTaskInfo = runningTaskInfoFactory.build({ name: fetchQuote.name });

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(newInput),
							inputHash: hashInput(newInput),
							taskName: fetchQuote.name,
							options: {},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							callOrdinal: 1,
							sequence: 1,
						},
						{ taskInfo: newTaskInfo }
					)
					.once(
						{
							id: newTaskInfo.id,
							attempts: 1,
							state: {
								status: "completed",
								output: asOpaquePayload("live-SKU-2"),
								definitionOutputCodecApplied: false,
							},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: completedTaskInfoFactory.build({ id: newTaskInfo.id, name: fetchQuote.name }) }
					);

				expect(await fetchQuote.start(run, recordedInput)).toBe("recorded-result");
				expect(await fetchQuote.start(run, newInput)).toBe("live-SKU-2");
			}));

		test("does not consume callOrdinal for replayed tasks in Promise.all before a new task", () =>
			withFakeClient(async (client) => {
				const recordedInput = "SKU-1";
				const recordedInputHash = hashInput(recordedInput);
				const recordedAddress = getCompositeId({ name: "fetch-quote", referenceId: recordedInputHash });
				const recordedTask = completedTaskInfoFactory.build({
					name: "fetch-quote",
					inputHash: recordedInputHash,
					state: { output: asOpaquePayload("recorded-result") },
				});
				const runRecord = runningWorkflowRunRecordFactory.build({
					tasks: { [recordedAddress]: [recordedTask] },
					nextTaskCallOrdinal: 1,
				});
				const run = createTestWorkflowRun(client, runRecord);

				const fetchQuote = task<string, string>({
					name: "fetch-quote",
					handler: async (input) => `live-${input}`,
				});
				const newInput = "SKU-2";
				const newTaskInfo = runningTaskInfoFactory.build({ name: fetchQuote.name });

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: asOpaquePayload(newInput),
							inputHash: hashInput(newInput),
							taskName: fetchQuote.name,
							options: {},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							callOrdinal: 1,
							sequence: 1,
						},
						{ taskInfo: newTaskInfo }
					)
					.once(
						{
							id: newTaskInfo.id,
							attempts: 1,
							state: {
								status: "completed",
								output: asOpaquePayload("live-SKU-2"),
								definitionOutputCodecApplied: false,
							},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: completedTaskInfoFactory.build({ id: newTaskInfo.id, name: fetchQuote.name }) }
					);

				const results = await Promise.all([fetchQuote.start(run, recordedInput), fetchQuote.start(run, newInput)]);
				expect(results).toEqual(["recorded-result", "live-SKU-2"]);
			}));

		test("releases the call-order gate when a middle call fails before manifest consumption without letting a later call jump ahead", () =>
			withFakeClient(async (client) => {
				const input = "SKU-1";
				const inputHash = hashInput(input);
				const address = getCompositeId({ name: "fetch-quote", referenceId: inputHash });
				const firstRecordedTask = completedTaskInfoFactory.build({
					name: "fetch-quote",
					inputHash,
					state: { output: asOpaquePayload("first-result") },
				});
				const thirdRecordedTask = completedTaskInfoFactory.build({
					name: "fetch-quote",
					inputHash,
					state: { output: asOpaquePayload("third-result") },
				});
				const runRecord = runningWorkflowRunRecordFactory.build({
					tasks: { [address]: [firstRecordedTask, thirdRecordedTask] },
				});

				const thirdHashStarted = createBinaryLatch();
				let hashCalls = 0;
				const outOfOrderHasher: BoundHasher = async (value) => {
					const callNumber = ++hashCalls;
					if (callNumber === 1) {
						await thirdHashStarted.wait();
					} else {
						thirdHashStarted.signal();
					}
					return hashInput(value);
				};

				const inputSchema: StandardSchemaV1<string> = {
					"~standard": {
						version: 1,
						vendor: "test",
						validate(value) {
							if (value === "bad-input") {
								throw new Error("sync schema boom");
							}
							return { value: value as string };
						},
					},
				};

				const run = createTestWorkflowRun(client, runRecord, { hasher: outOfOrderHasher });
				const fetchQuote = task({
					name: "fetch-quote",
					schema: { input: inputSchema },
					handler: async (_sku: string): Promise<string> => "unexpected-live-execution",
				});

				const settled = await Promise.allSettled([
					fetchQuote.start(run, input),
					fetchQuote.start(run, "bad-input"),
					fetchQuote.start(run, input),
				]);

				expect(settled).toEqual([
					{ status: "fulfilled", value: "first-result" },
					{ status: "rejected", reason: expect.objectContaining({ message: "sync schema boom" }) },
					{ status: "fulfilled", value: "third-result" },
				]);
			}));
	});
});

describe("a task handler that uses the workflow run", () => {
	test("fails the task and the run without a retry when the handler starts another task", () =>
		withFakeClient(async (client) => {
			const runRecord = runningWorkflowRunRecordFactory.build();
			// The max inline wait is long enough for a retry to run at once, in this process. If the task
			// were retried, the handler would run again and `handlerCalls` would be more than 1.
			const run = createTestWorkflowRun(client, runRecord, { maxInlineWaitMs: Number.MAX_SAFE_INTEGER });

			const retry = { type: "fixed", maxAttempts: 3, delayMs: 1 } as const;
			const sendReceipt = task({ name: "send-receipt", handler: async () => "receipt sent" });
			let handlerCalls = 0;
			const chargeCard = task({
				name: "charge-card",
				handler: async () => {
					handlerCalls++;
					return sendReceipt.start(run);
				},
				retry,
			});

			const runningTaskInfo = runningTaskInfoFactory.build({ name: chargeCard.name });

			client.api.task.transitionStateV1
				.once(
					{
						type: "create",
						input: undefined,
						inputHash: hashInput(undefined),
						taskName: chargeCard.name,
						options: { retry },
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
							error: expect.objectContaining({
								name: "WorkflowRunUsedInTaskHandlerError",
								message: `Task charge-card cannot use workflow run ${runRecord.id} inside its handler`,
							}),
						},
						workflowRunId: runRecord.id,
						expectedWorkflowRunRevision: runRecord.revision,
						sequence: 2,
					},
					{ taskInfo: runningTaskInfo }
				);
			client.api.workflowRun.transitionStateV1.once(
				{
					type: "optimistic",
					id: runRecord.id,
					state: { status: "failed", cause: "task", taskId: runningTaskInfo.id },
					expectedRevision: runRecord.revision,
				},
				{
					revision: runRecord.revision + 1,
					state: { status: "failed", cause: "task", taskId: runningTaskInfo.id },
					attempts: runRecord.attempts,
				}
			);

			await expect(chargeCard.start(run)).rejects.toBeInstanceOf(WorkflowRunFailedError);
			expect(handlerCalls).toBe(1);
		}));

	test("fails the task and the run when the handler catches the error and returns", () =>
		withFakeClient(async (client) => {
			const runRecord = runningWorkflowRunRecordFactory.build();
			const run = createTestWorkflowRun(client, runRecord);

			const sendReceipt = task({ name: "send-receipt", handler: async () => "receipt sent" });
			const chargeCard = task({
				name: "charge-card",
				handler: async () => {
					try {
						await sendReceipt.start(run);
					} catch {}
					return "charged";
				},
			});

			const runningTaskInfo = runningTaskInfoFactory.build({ name: chargeCard.name });

			client.api.task.transitionStateV1
				.once(
					{
						type: "create",
						input: undefined,
						inputHash: hashInput(undefined),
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
							error: expect.objectContaining({ name: "WorkflowRunUsedInTaskHandlerError" }),
						},
						workflowRunId: runRecord.id,
						expectedWorkflowRunRevision: runRecord.revision,
						sequence: 2,
					},
					{ taskInfo: runningTaskInfo }
				);
			client.api.workflowRun.transitionStateV1.once(
				{
					type: "optimistic",
					id: runRecord.id,
					state: { status: "failed", cause: "task", taskId: runningTaskInfo.id },
					expectedRevision: runRecord.revision,
				},
				{
					revision: runRecord.revision + 1,
					state: { status: "failed", cause: "task", taskId: runningTaskInfo.id },
					attempts: runRecord.attempts,
				}
			);

			await expect(chargeCard.start(run)).rejects.toBeInstanceOf(WorkflowRunFailedError);
		}));

	test("lets the workflow handler start a task while another task's handler is running", () =>
		withFakeClient(async (client) => {
			const runRecord = runningWorkflowRunRecordFactory.build();
			const run = createTestWorkflowRun(client, runRecord);

			const chargeCardHandlerStarted = createBinaryLatch();
			const finishChargeCardHandler = createBinaryLatch();
			const chargeCard = task({
				name: "charge-card",
				handler: async () => {
					chargeCardHandlerStarted.signal();
					await finishChargeCardHandler.wait();
					return "charged";
				},
			});
			const reserveStock = task({ name: "reserve-stock", handler: async () => "reserved" });

			const runningChargeCard = runningTaskInfoFactory.build({ name: chargeCard.name });
			const completedChargeCard = completedTaskInfoFactory.build({
				id: runningChargeCard.id,
				name: chargeCard.name,
				state: { output: asOpaquePayload("charged") },
			});
			const runningReserveStock = runningTaskInfoFactory.build({ name: reserveStock.name });
			const completedReserveStock = completedTaskInfoFactory.build({
				id: runningReserveStock.id,
				name: reserveStock.name,
				state: { output: asOpaquePayload("reserved") },
			});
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
					{ taskInfo: runningChargeCard }
				)
				.once(
					{
						type: "create",
						input: undefined,
						inputHash,
						taskName: reserveStock.name,
						options: {},
						workflowRunId: runRecord.id,
						expectedWorkflowRunRevision: runRecord.revision,
						callOrdinal: 1,
						sequence: 2,
					},
					{ taskInfo: runningReserveStock }
				)
				.once(
					{
						id: runningReserveStock.id,
						attempts: 1,
						state: completedReserveStock.state,
						workflowRunId: runRecord.id,
						expectedWorkflowRunRevision: runRecord.revision,
						sequence: 3,
					},
					{ taskInfo: completedReserveStock }
				)
				.once(
					{
						id: runningChargeCard.id,
						attempts: 1,
						state: completedChargeCard.state,
						workflowRunId: runRecord.id,
						expectedWorkflowRunRevision: runRecord.revision,
						sequence: 4,
					},
					{ taskInfo: completedChargeCard }
				);

			const charging = chargeCard.start(run);
			await chargeCardHandlerStarted.wait();
			expect(await reserveStock.start(run)).toBe("reserved");
			finishChargeCardHandler.signal();

			expect(await charging).toBe("charged");
		}));
});

describe("a control-flow error the task handler throws itself", () => {
	const createControlFlowErrorByName: {
		[Member in ControlFlowError as Member["name"]]: (id: WorkflowRunId) => Member;
	} = {
		WorkflowRunSuspendedError: (id) => new WorkflowRunSuspendedError(id),
		WorkflowRunStateUnknownError: (id) => new WorkflowRunStateUnknownError(id, new Error("fetch failed")),
		WorkflowRunRevisionConflictError: (id) => new WorkflowRunRevisionConflictError(id),
		WorkflowRunFailedError: (id) => new WorkflowRunFailedError(id, 1),
		WorkflowRunNotExecutableError: (id) => new WorkflowRunNotExecutableError(id, "paused"),
		NonDeterminismError: (id) => new NonDeterminismError(id, 1, "divergence"),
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
		test(`counts a ${name} as a failed attempt`, () =>
			withFakeClient(async (client) => {
				const runRecord = runningWorkflowRunRecordFactory.build();
				const run = createTestWorkflowRun(client, runRecord);

				const chargeCard = task({
					name: "charge-card",
					handler: async (): Promise<string> => {
						throw createControlFlowError(runRecord.id as WorkflowRunId);
					},
				});

				const runningTaskInfo = runningTaskInfoFactory.build({ name: chargeCard.name });

				client.api.task.transitionStateV1
					.once(
						{
							type: "create",
							input: undefined,
							inputHash: hashInput(undefined),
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
								error: expect.objectContaining({ name }),
							},
							workflowRunId: runRecord.id,
							expectedWorkflowRunRevision: runRecord.revision,
							sequence: 2,
						},
						{ taskInfo: runningTaskInfo }
					);

				await expect(chargeCard.start(run)).rejects.toBeInstanceOf(TaskFailedError);
			}));
	}
});

describe("task input/output serializability", () => {
	test("accepts an interface as output", () => {
		interface Receipt {
			id: string;
			total: number;
		}
		const charge = task({
			name: "charge",
			async handler() {
				const output: Receipt = { id: "r1", total: 5 };
				return output;
			},
		});
		expectTypeOf(charge).toEqualTypeOf<Task<void, Receipt>>();
	});

	test("rejects an output that cannot be stored", () => {
		// @ts-expect-error output.chargedAt is Date
		task({ name: "charge", handler: async () => ({ chargedAt: new Date() }) });
	});

	test("rejects an input that cannot be stored", () => {
		// @ts-expect-error input.since is Date
		task({ name: "charge", handler: async (input: { since: Date }) => input.since.toISOString() });
	});

	test("rejects an output typed any", () => {
		// @ts-expect-error output is any
		task({ name: "charge", handler: async () => JSON.parse("{}") });
	});
});

describe("task output on the first run", () => {
	test("returns the output as JSON stores it, so the first run sees what a replay will see", () =>
		withFakeClient(async (client) => {
			const runRecord = runningWorkflowRunRecordFactory.build();
			const run = createTestWorkflowRun(client, runRecord);
			const syncInventory = task<string, { syncedAt: string }>({
				name: "sync-inventory",
				handler: async () => {
					// The type says string but it really is a date
					return { syncedAt: new Date(0) as unknown as string };
				},
			});
			const input = "wh-1";
			const storedOutput = { syncedAt: "1970-01-01T00:00:00.000Z" };
			const runningTaskInfo = runningTaskInfoFactory.build({ name: syncInventory.name });
			const completedTaskInfo = completedTaskInfoFactory.build({
				id: runningTaskInfo.id,
				name: syncInventory.name,
				state: { output: asOpaquePayload(storedOutput) },
			});

			client.api.task.transitionStateV1
				.once(
					{
						type: "create",
						input: asOpaquePayload(input),
						inputHash: hashInput(input),
						taskName: syncInventory.name,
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
						state: completedTaskInfo.state,
						workflowRunId: runRecord.id,
						expectedWorkflowRunRevision: runRecord.revision,
						sequence: 2,
					},
					{ taskInfo: completedTaskInfo }
				);

			expect(await syncInventory.start(run, input)).toEqual(storedOutput);
		}));

	test("fails the task and the run without a retry when the output cannot be stored as JSON", () =>
		withFakeClient(async (client) => {
			const runRecord = runningWorkflowRunRecordFactory.build();
			// The max inline wait admits the retry delay, so an output that cannot be stored counted as a
			// failed attempt would run the handler again in process.
			const run = createTestWorkflowRun(client, runRecord, { maxInlineWaitMs: Number.MAX_SAFE_INTEGER });

			const retry = { type: "fixed", maxAttempts: 3, delayMs: 1 } as const;
			let handlerCalls = 0;
			const countStock = task<string, number>({
				name: "count-stock",
				handler: async () => {
					handlerCalls++;
					// The type says number but it really is a bigint
					return 12n as unknown as number;
				},
				retry,
			});
			const input = "wh-1";
			const runningTaskInfo = runningTaskInfoFactory.build({ name: countStock.name });

			client.api.task.transitionStateV1
				.once(
					{
						type: "create",
						input: asOpaquePayload(input),
						inputHash: hashInput(input),
						taskName: countStock.name,
						options: { retry },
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
						state: { status: "failed", error: expect.objectContaining({ name: "TypeError" }) },
						workflowRunId: runRecord.id,
						expectedWorkflowRunRevision: runRecord.revision,
						sequence: 2,
					},
					{
						taskInfo: failedTaskInfoFactory.build({
							id: runningTaskInfo.id,
							name: countStock.name,
							state: { status: "failed", error: { name: "TypeError", message: "cannot serialize a bigint" } },
						}),
					}
				);
			client.api.workflowRun.transitionStateV1.once(
				{
					type: "optimistic",
					id: runRecord.id,
					state: { status: "failed", cause: "task", taskId: runningTaskInfo.id },
					expectedRevision: runRecord.revision,
				},
				{
					revision: runRecord.revision + 1,
					state: { status: "failed", cause: "task", taskId: runningTaskInfo.id },
					attempts: runRecord.attempts,
				}
			);

			await expect(countStock.start(run, input)).rejects.toBeInstanceOf(WorkflowRunFailedError);
			expect(handlerCalls).toBe(1);
		}));

	test("returns undefined when the handler returns nothing", () =>
		withFakeClient(async (client) => {
			const runRecord = runningWorkflowRunRecordFactory.build();
			const run = createTestWorkflowRun(client, runRecord);
			const ping = task({ name: "ping", handler: async () => {} });
			const runningTaskInfo = runningTaskInfoFactory.build({ name: ping.name });

			client.api.task.transitionStateV1
				.once(
					{
						type: "create",
						input: undefined,
						inputHash: hashInput(undefined),
						taskName: ping.name,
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
						state: { status: "completed", output: undefined, definitionOutputCodecApplied: false },
						workflowRunId: runRecord.id,
						expectedWorkflowRunRevision: runRecord.revision,
						sequence: 2,
					},
					{ taskInfo: { ...runningTaskInfo, state: { status: "completed", definitionOutputCodecApplied: false } } }
				);

			expect(await ping.start(run)).toBeUndefined();
		}));
});
