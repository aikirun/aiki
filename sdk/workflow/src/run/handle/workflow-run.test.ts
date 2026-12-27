import { withFakeClient } from "@aikirun/testing/client";
import {
	baseWorkflowRunRecordFactory,
	runningWorkflowRunRecordFactory,
	workflowRunStateByStatus,
} from "@aikirun/testing/data-factory/workflow/run";
import { runningTaskInfoFactory } from "@aikirun/testing/data-factory/workflow/task";
import { asOpaquePayload } from "@aikirun/testing/payload";
import type { TransitionTaskStateToRunningCreate } from "@aikirun/types/api/task";
import type { WorkflowRunTransitionStateRequestPessimistic } from "@aikirun/types/api/workflow-run";
import { INTERNAL } from "@aikirun/types/symbols";
import type { WorkflowRunId, WorkflowRunRecord } from "@aikirun/types/workflow/run";
import {
	ClientCodecMissingError,
	WORKFLOW_RUN_STATUSES,
	WorkflowRunNotExecutableError,
	WorkflowRunRevisionConflictError,
	WorkflowRunStateUnknownError,
	WorkflowRunSuspendedError,
} from "@aikirun/types/workflow/run";
import { describe, expect, test } from "vitest";

import { isRequestInvalid, isRequestUnanswered, type WorkflowRunHandle, workflowRunHandle } from "./workflow-run";
import { attributes } from "../../attributes";

describe("workflowRunHandle", () => {
	describe("construction", () => {
		test("the record overload returns a handle to the given run synchronously", () =>
			withFakeClient((client) => {
				const record = runningWorkflowRunRecordFactory.build();

				const handle = workflowRunHandle(client, record);

				expect(handle.run).toEqual(record);
			}));

		test("returns a handle for a run that expects a client codec even when the client has none", () =>
			withFakeClient((client) => {
				const record = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });

				const handle = workflowRunHandle(client, record);

				expect(handle.run).toEqual(record);
			}));

		test("returns a handle for a run that expects an input codec even when the definition has none", () =>
			withFakeClient((client) => {
				const record = runningWorkflowRunRecordFactory.build({ definitionInputCodecApplied: true });

				const handle = workflowRunHandle(client, record);

				expect(handle.run).toEqual(record);
			}));

		test("the id overload fetches the run via getByIdV1", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				client.api.workflowRun.getByIdV1.once({ id: record.id }, { run: record });

				const handle = await workflowRunHandle(client, record.id as WorkflowRunId);

				expect(handle.run).toEqual(record);
			}));
	});

	describe("refresh", () => {
		test("refetches the run and replaces the held record", () =>
			withFakeClient(async (client) => {
				const initial = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, initial);

				const refreshed: WorkflowRunRecord = {
					...baseWorkflowRunRecordFactory.build({ id: initial.id }),
					state: { status: "completed", output: asOpaquePayload("done"), definitionOutputCodecApplied: false },
				};
				client.api.workflowRun.getByIdV1.once({ id: initial.id }, { run: refreshed });

				await handle.refresh();

				expect(handle.run).toEqual(refreshed);
			}));
	});

	describe("transitionStateOptimistic", () => {
		test("uses the optimistic path with the run revision for a non-lifecycle transition", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ revision: 3, attempts: 1 });
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.transitionStateV1.once(
					{ type: "optimistic", id: record.id, state: { status: "running" }, expectedRevision: 3 },
					{ revision: 4, state: { status: "running" }, attempts: 2 }
				);

				await handle[INTERNAL].transitionStateOptimistic({ status: "running" });

				expect(handle.run.revision).toBe(4);
				expect(handle.run.attempts).toBe(2);
				expect(handle.run.state).toEqual({ status: "running" });
			}));

		test("maps a revision conflict to WorkflowRunRevisionConflictError", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ revision: 3 });
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.transitionStateV1.rejectsOnce(
					{ type: "optimistic", id: record.id, state: { status: "running" }, expectedRevision: 3 },
					{ code: "WORKFLOW_RUN_REVISION_CONFLICT" }
				);

				await expect(handle[INTERNAL].transitionStateOptimistic({ status: "running" })).rejects.toBeInstanceOf(
					WorkflowRunRevisionConflictError
				);
			}));

		test("reports the run's state as unknown when no response arrives", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ revision: 3 });
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.transitionStateV1.rejectsOnce(
					{ type: "optimistic", id: record.id, state: { status: "running" }, expectedRevision: 3 },
					new Error("fetch failed")
				);

				await expect(handle[INTERNAL].transitionStateOptimistic({ status: "running" })).rejects.toBeInstanceOf(
					WorkflowRunStateUnknownError
				);
			}));

		test("passes on a rejection from the server as it is", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ revision: 3 });
				const handle = workflowRunHandle(client, record);
				const rejection = { code: "BAD_REQUEST", status: 400 };

				client.api.workflowRun.transitionStateV1.rejectsOnce(
					{ type: "optimistic", id: record.id, state: { status: "running" }, expectedRevision: 3 },
					rejection
				);

				await expect(handle[INTERNAL].transitionStateOptimistic({ status: "running" })).rejects.toBe(rejection);
			}));
	});

	describe("transitionTaskState", () => {
		test("injects the run id, revision and sequence, and returns the task info", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ revision: 5 });
				const handle = workflowRunHandle(client, record);

				const taskInfo = runningTaskInfoFactory.build();
				const request: Omit<
					TransitionTaskStateToRunningCreate,
					"workflowRunId" | "expectedWorkflowRunRevision" | "sequence"
				> = {
					type: "create",
					taskName: "reserve-seat",
					options: {},
					inputHash: "hash",
				};
				client.api.task.transitionStateV1.once(
					{ ...request, workflowRunId: record.id, expectedWorkflowRunRevision: 5, sequence: 1 },
					{ taskInfo }
				);

				const result = await handle[INTERNAL].transitionTaskState(request);

				expect(result).toEqual(taskInfo);
			}));

		test("numbers task transition requests in the order they are sent, including requests sent together", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ revision: 5 });
				const handle = workflowRunHandle(client, record);

				const reserveSeat = {
					type: "create",
					taskName: "reserve-seat",
					options: {},
					inputHash: "seat-hash",
				} as const;
				const chargeCard = {
					type: "create",
					taskName: "charge-card",
					options: {},
					inputHash: "card-hash",
				} as const;
				const sendReceipt = {
					type: "create",
					taskName: "send-receipt",
					options: {},
					inputHash: "receipt-hash",
				} as const;

				client.api.task.transitionStateV1
					.once(
						{ ...reserveSeat, workflowRunId: record.id, expectedWorkflowRunRevision: 5, sequence: 1 },
						{ taskInfo: runningTaskInfoFactory.build() }
					)
					.once(
						{ ...chargeCard, workflowRunId: record.id, expectedWorkflowRunRevision: 5, sequence: 2 },
						{ taskInfo: runningTaskInfoFactory.build() }
					)
					.once(
						{ ...sendReceipt, workflowRunId: record.id, expectedWorkflowRunRevision: 5, sequence: 3 },
						{ taskInfo: runningTaskInfoFactory.build() }
					);

				await Promise.all([
					handle[INTERNAL].transitionTaskState(reserveSeat),
					handle[INTERNAL].transitionTaskState(chargeCard),
				]);
				await handle[INTERNAL].transitionTaskState(sendReceipt);
			}));

		test("maps a revision conflict to WorkflowRunRevisionConflictError", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ revision: 5 });
				const handle = workflowRunHandle(client, record);

				const request: Omit<
					TransitionTaskStateToRunningCreate,
					"workflowRunId" | "expectedWorkflowRunRevision" | "sequence"
				> = {
					type: "create",
					taskName: "reserve-seat",
					options: {},
					inputHash: "hash",
				};
				client.api.task.transitionStateV1.rejectsOnce(
					{ ...request, workflowRunId: record.id, expectedWorkflowRunRevision: 5, sequence: 1 },
					{ code: "WORKFLOW_RUN_REVISION_CONFLICT" }
				);

				await expect(handle[INTERNAL].transitionTaskState(request)).rejects.toBeInstanceOf(
					WorkflowRunRevisionConflictError
				);
			}));

		test("reports the run's state as unknown when no response arrives", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ revision: 5 });
				const handle = workflowRunHandle(client, record);
				const request: Omit<
					TransitionTaskStateToRunningCreate,
					"workflowRunId" | "expectedWorkflowRunRevision" | "sequence"
				> = {
					type: "create",
					taskName: "reserve-seat",
					options: {},
					inputHash: "hash",
				};
				client.api.task.transitionStateV1.rejectsOnce(
					{ ...request, workflowRunId: record.id, expectedWorkflowRunRevision: 5, sequence: 1 },
					new Error("fetch failed")
				);

				await expect(handle[INTERNAL].transitionTaskState(request)).rejects.toBeInstanceOf(
					WorkflowRunStateUnknownError
				);
			}));

		test("passes on a rejection from the server as it is", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ revision: 5 });
				const handle = workflowRunHandle(client, record);
				const rejection = { code: "BAD_REQUEST", status: 400 };
				const request: Omit<
					TransitionTaskStateToRunningCreate,
					"workflowRunId" | "expectedWorkflowRunRevision" | "sequence"
				> = {
					type: "create",
					taskName: "reserve-seat",
					options: {},
					inputHash: "hash",
				};
				client.api.task.transitionStateV1.rejectsOnce(
					{ ...request, workflowRunId: record.id, expectedWorkflowRunRevision: 5, sequence: 1 },
					rejection
				);

				await expect(handle[INTERNAL].transitionTaskState(request)).rejects.toBe(rejection);
			}));
	});

	describe("assertExecutionAllowed", () => {
		for (const status of WORKFLOW_RUN_STATUSES) {
			if (status === "queued" || status === "running") {
				test(`allows execution when the run is ${status}`, () =>
					withFakeClient((client) => {
						const record: WorkflowRunRecord = {
							...baseWorkflowRunRecordFactory.build(),
							state: workflowRunStateByStatus[status],
						};
						const handle = workflowRunHandle(client, record);

						expect(() => handle[INTERNAL].assertExecutionAllowed()).not.toThrow();
					}));
			} else {
				test(`throws WorkflowRunNotExecutableError when the run is ${status}`, () =>
					withFakeClient((client) => {
						const record: WorkflowRunRecord = {
							...baseWorkflowRunRecordFactory.build(),
							state: workflowRunStateByStatus[status],
						};
						const handle = workflowRunHandle(client, record);

						expect(() => handle[INTERNAL].assertExecutionAllowed()).toThrow(WorkflowRunNotExecutableError);
					}));
			}
		}
	});

	describe("executeIfAllowed", () => {
		test("returns what the function returns", () =>
			withFakeClient(async (client) => {
				const handle = workflowRunHandle(client, runningWorkflowRunRecordFactory.build());

				expect(await handle[INTERNAL].executeIfAllowed(async () => "charged")).toBe("charged");
			}));

		test("ends the execution when the function throws a control-flow error", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, record);
				const suspension = new WorkflowRunSuspendedError(record.id as WorkflowRunId);

				await expect(handle[INTERNAL].executeIfAllowed(() => Promise.reject(suspension))).rejects.toBe(suspension);

				expect(() => handle[INTERNAL].assertExecutionAllowed()).toThrow(WorkflowRunSuspendedError);
			}));

		test("leaves the execution going when the function throws a plain Error", () =>
			withFakeClient(async (client) => {
				const handle = workflowRunHandle(client, runningWorkflowRunRecordFactory.build());
				const cardDeclined = new Error("card declined");

				await expect(handle[INTERNAL].executeIfAllowed(() => Promise.reject(cardDeclined))).rejects.toBe(cardDeclined);

				expect(() => handle[INTERNAL].assertExecutionAllowed()).not.toThrow();
			}));

		test("does not run the function once the execution has ended", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, record);
				const suspension = new WorkflowRunSuspendedError(record.id as WorkflowRunId);
				await expect(handle[INTERNAL].executeIfAllowed(() => Promise.reject(suspension))).rejects.toBe(suspension);

				let functionRan = false;
				await expect(
					handle[INTERNAL].executeIfAllowed(async () => {
						functionRan = true;
					})
				).rejects.toBe(suspension);

				expect(functionRan).toBe(false);
			}));

		test("keeps the first error when two calls end the execution", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, record);
				const suspension = new WorkflowRunSuspendedError(record.id as WorkflowRunId);
				const stateUnknown = new WorkflowRunStateUnknownError(record.id as WorkflowRunId, new Error("fetch failed"));

				await Promise.allSettled([
					handle[INTERNAL].executeIfAllowed(() => Promise.reject(suspension)),
					handle[INTERNAL].executeIfAllowed(() => Promise.reject(stateUnknown)),
				]);

				expect(() => handle[INTERNAL].assertExecutionAllowed()).toThrow(WorkflowRunSuspendedError);
			}));
	});

	describe("lifecycle transitions take the pessimistic path", () => {
		test("cancel records the cancelled state and carries the reason", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ revision: 2 });
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.transitionStateV1.once(
					{ type: "pessimistic", id: record.id, state: { status: "cancelled", explanation: "operator stopped it" } },
					{ revision: 3, state: { status: "cancelled" }, attempts: record.attempts }
				);

				await handle.cancel("operator stopped it");

				expect(handle.run.state).toEqual({ status: "cancelled" });
				expect(handle.run.revision).toBe(3);
			}));

		test("cancel succeeds for a run that expects a client codec even when the client has none", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true, revision: 2 });
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.transitionStateV1.once(
					{ type: "pessimistic", id: record.id, state: { status: "cancelled" } },
					{ revision: 3, state: { status: "cancelled" }, attempts: record.attempts }
				);

				await handle.cancel();

				expect(handle.run.state).toEqual({ status: "cancelled" });
			}));

		test("pause requests the paused state", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.transitionStateV1.once(
					{ type: "pessimistic", id: record.id, state: { status: "paused" } },
					{ revision: record.revision + 1, state: { status: "paused" }, attempts: record.attempts }
				);

				await handle.pause();
			}));

		test("resume schedules the run immediately with reason 'resume'", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.transitionStateV1.once(
					{
						type: "pessimistic",
						id: record.id,
						state: { status: "scheduled", scheduledInMs: 0, reason: "resumption" },
					},
					{
						revision: record.revision + 1,
						state: { status: "scheduled", scheduledAt: 0, reason: "resumption" },
						attempts: record.attempts,
					}
				);

				await handle.resume();
			}));

		test("wakeup schedules the run immediately with reason 'wakeup_early'", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.transitionStateV1.once(
					{
						type: "pessimistic",
						id: record.id,
						state: { status: "scheduled", scheduledInMs: 0, reason: "wakeup_early" },
					},
					{
						revision: record.revision + 1,
						state: { status: "scheduled", scheduledAt: 0, reason: "new" },
						attempts: record.attempts,
					}
				);

				await handle.wakeup();
			}));

		const lifecycleCalls: Record<
			"cancel" | "pause" | "resume" | "wakeup",
			{
				state: WorkflowRunTransitionStateRequestPessimistic["state"];
				call: (handle: WorkflowRunHandle<unknown, null>) => Promise<void>;
			}
		> = {
			cancel: {
				state: { status: "cancelled", explanation: "operator stopped it" },
				call: (handle) => handle.cancel("operator stopped it"),
			},
			pause: { state: { status: "paused" }, call: (handle) => handle.pause() },
			resume: {
				state: { status: "scheduled", scheduledInMs: 0, reason: "resumption" },
				call: (handle) => handle.resume(),
			},
			wakeup: {
				state: { status: "scheduled", scheduledInMs: 0, reason: "wakeup_early" },
				call: (handle) => handle.wakeup(),
			},
		};

		for (const [name, { state, call }] of Object.entries(lifecycleCalls)) {
			test(`${name} passes on the error as it is when no response arrives`, () =>
				withFakeClient(async (client) => {
					const record = runningWorkflowRunRecordFactory.build();
					const handle = workflowRunHandle(client, record);
					const error = new Error("fetch failed");

					client.api.workflowRun.transitionStateV1.rejectsOnce({ type: "pessimistic", id: record.id, state }, error);

					await expect(call(handle)).rejects.toBe(error);
				}));
		}
	});

	describe("attributes", () => {
		test("set sends the values made by from", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.setAttributesV1.once({
					id: record.id,
					attributes: [{ name: "reviewed", value: true }],
				});

				await handle.attributes.set(attributes({ reviewed: "boolean" }).from({ reviewed: true }));
			}));

		test("remove sends the names of the attributes", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.removeAttributesV1.once({ id: record.id, names: ["reviewed"] });

				await handle.attributes.remove(["reviewed"]);
			}));

		test("get returns every attribute as a list", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, record);
				const runAttributes = [
					{ name: "customer", type: "string" as const, value: "abc" },
					{ name: "reviewed", type: "boolean" as const, value: false },
				];

				client.api.workflowRun.getAttributesV1.once({ id: record.id }, { attributes: runAttributes });

				expect(await handle.attributes.get()).toEqual(runAttributes);
			}));
	});

	describe("wait", () => {
		test("resolves with the state when the run terminates", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.hasTerminatedV1.once({ id: record.id }, { terminated: true });
				const completed: WorkflowRunRecord = {
					...baseWorkflowRunRecordFactory.build({ id: record.id }),
					state: { status: "completed", output: asOpaquePayload("done"), definitionOutputCodecApplied: false },
				};
				client.api.workflowRun.getByIdV1.once({ id: record.id }, { run: completed });

				const result = await handle.wait();

				expect(result).toEqual({ success: true, state: { status: "completed", output: "done" } });
			}));

		test("decodes the completed output through the run's codec", () =>
			withFakeClient(async (client) => {
				const storedOutput = asOpaquePayload({ stored: true });
				client[INTERNAL].codec = {
					encode: async (payload) => payload,
					decode: async (payload) => {
						expect(payload).toEqual(storedOutput);
						return "done";
					},
				};
				const record = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.hasTerminatedV1.once({ id: record.id }, { terminated: true });
				const completed: WorkflowRunRecord = {
					...baseWorkflowRunRecordFactory.build({ id: record.id, clientCodecApplied: true }),
					state: { status: "completed", output: storedOutput, definitionOutputCodecApplied: false },
				};
				client.api.workflowRun.getByIdV1.once({ id: record.id }, { run: completed });

				const result = await handle.wait();

				expect(result).toEqual({ success: true, state: { status: "completed", output: "done" } });
			}));

		test("decodes the completed output through the client codec then the definition output codec", () =>
			withFakeClient(async (client) => {
				const storedOutput = asOpaquePayload({ client: { def: "done" } });
				client[INTERNAL].codec = {
					encode: async (payload) => payload,
					decode: async (payload) => {
						expect(payload).toEqual(storedOutput);
						return { def: "done" };
					},
				};
				const record = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });
				const handle = workflowRunHandle(client, record, {
					definitionCodec: {
						output: {
							encode: async (payload) => payload,
							decode: async (payload) => {
								expect(payload).toEqual({ def: "done" });
								return "done";
							},
						},
					},
				});

				client.api.workflowRun.hasTerminatedV1.once({ id: record.id }, { terminated: true });
				const completed: WorkflowRunRecord = {
					...baseWorkflowRunRecordFactory.build({ id: record.id, clientCodecApplied: true }),
					state: { status: "completed", output: storedOutput, definitionOutputCodecApplied: true },
				};
				client.api.workflowRun.getByIdV1.once({ id: record.id }, { run: completed });

				const result = await handle.wait();

				expect(result).toEqual({ success: true, state: { status: "completed", output: "done" } });
			}));

		test("throws WorkflowDefinitionCodecMissingError when the completed output expects an output codec the definition lacks", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.hasTerminatedV1.once({ id: record.id }, { terminated: true });
				const completed: WorkflowRunRecord = {
					...baseWorkflowRunRecordFactory.build({ id: record.id }),
					state: {
						status: "completed",
						output: asOpaquePayload({ def: "done" }),
						definitionOutputCodecApplied: true,
					},
				};
				client.api.workflowRun.getByIdV1.once({ id: record.id }, { run: completed });

				await expect(handle.wait()).rejects.toMatchObject({
					name: "WorkflowDefinitionCodecMissingError",
					slot: "output",
					message: expect.stringContaining("output"),
				});
			}));

		test("decodes the completed output through the client codec only when definitionOutputCodecApplied is false even though a definition codec is present", () =>
			withFakeClient(async (client) => {
				const storedOutput = asOpaquePayload({ client: "done" });
				client[INTERNAL].codec = {
					encode: async (payload) => payload,
					decode: async (payload) => {
						expect(payload).toEqual(storedOutput);
						return (payload as { client: string }).client;
					},
				};
				const record = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });
				const handle = workflowRunHandle(client, record, {
					definitionCodec: {
						output: {
							encode: async (payload) => payload,
							decode: async () => {
								throw new Error("definition output codec must not run when definitionOutputCodecApplied is false");
							},
						},
					},
				});

				client.api.workflowRun.hasTerminatedV1.once({ id: record.id }, { terminated: true });
				const completed: WorkflowRunRecord = {
					...baseWorkflowRunRecordFactory.build({ id: record.id, clientCodecApplied: true }),
					state: { status: "completed", output: storedOutput, definitionOutputCodecApplied: false },
				};
				client.api.workflowRun.getByIdV1.once({ id: record.id }, { run: completed });

				const result = await handle.wait();

				expect(result).toEqual({ success: true, state: { status: "completed", output: "done" } });
			}));

		test("throws ClientCodecMissingError when the completed output expects a client codec the client lacks", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.hasTerminatedV1.once({ id: record.id }, { terminated: true });
				const completed: WorkflowRunRecord = {
					...baseWorkflowRunRecordFactory.build({ id: record.id, clientCodecApplied: true }),
					state: {
						status: "completed",
						output: asOpaquePayload({ client: "done" }),
						definitionOutputCodecApplied: false,
					},
				};
				client.api.workflowRun.getByIdV1.once({ id: record.id }, { run: completed });

				await expect(handle.wait()).rejects.toBeInstanceOf(ClientCodecMissingError);
			}));

		test("resolves when a run that expects a client codec fails even when the client has none", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build({ clientCodecApplied: true });
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.hasTerminatedV1.once({ id: record.id }, { terminated: true });
				const failed: WorkflowRunRecord = {
					...baseWorkflowRunRecordFactory.build({ id: record.id, clientCodecApplied: true }),
					state: { status: "failed", cause: "self", error: { name: "Error", message: "boom" } },
				};
				client.api.workflowRun.getByIdV1.once({ id: record.id }, { run: failed });

				const result = await handle.wait();

				expect(result).toEqual({
					success: true,
					state: { status: "failed", cause: "self", error: { name: "Error", message: "boom" } },
				});
			}));

		test("resolves with whatever terminal state the run reached", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.hasTerminatedV1.once({ id: record.id }, { terminated: true });
				const failed: WorkflowRunRecord = {
					...baseWorkflowRunRecordFactory.build({ id: record.id }),
					state: { status: "failed", cause: "self", error: { name: "Error", message: "boom" } },
				};
				client.api.workflowRun.getByIdV1.once({ id: record.id }, { run: failed });

				const result = await handle.wait();

				expect(result).toEqual({
					success: true,
					state: { status: "failed", cause: "self", error: { name: "Error", message: "boom" } },
				});
			}));

		test("polls until the run terminates", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.hasTerminatedV1
					.once({ id: record.id }, { terminated: false })
					.once({ id: record.id }, { terminated: true });
				const completed: WorkflowRunRecord = {
					...baseWorkflowRunRecordFactory.build({ id: record.id }),
					state: { status: "completed", output: asOpaquePayload(42), definitionOutputCodecApplied: false },
				};
				client.api.workflowRun.getByIdV1.once({ id: record.id }, { run: completed });

				const result = await handle.wait({ interval: { milliseconds: 1 } });

				expect(result).toEqual({ success: true, state: { status: "completed", output: 42 } });
			}));

		test("returns timeout after a final poll at the deadline", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, record);

				client.api.workflowRun.hasTerminatedV1
					.once({ id: record.id }, { terminated: false })
					.once({ id: record.id }, { terminated: false });

				// timeout < interval: the sleep after the first poll is capped to the remaining
				// budget, and exactly one more poll happens at the deadline before giving up
				const result = await handle.wait({
					interval: { seconds: 2 },
					timeout: { milliseconds: 20 },
				});

				expect(result).toEqual({ success: false, cause: "timeout" });
			}));

		test("returns aborted immediately when the signal is already aborted", () =>
			withFakeClient(async (client) => {
				const record = runningWorkflowRunRecordFactory.build();
				const handle = workflowRunHandle(client, record);

				const controller = new AbortController();
				controller.abort();

				const result = await handle.wait({ signal: controller.signal });

				expect(result).toEqual({ success: false, cause: "aborted" });
			}));
	});
});

describe("isRequestUnanswered", () => {
	const unansweredRequestErrors: Array<{ name: string; error: unknown }> = [
		{ name: "no response arrives", error: new Error("fetch failed") },
		{ name: "the server answers with a 500", error: { code: "INTERNAL_SERVER_ERROR", status: 500 } },
		{ name: "the request times out with a 408", error: { code: "TIMEOUT", status: 408 } },
		{ name: "the request is rate-limited with a 429", error: { code: "TOO_MANY_REQUESTS", status: 429 } },
	];

	for (const { name, error } of unansweredRequestErrors) {
		test(`is true when ${name}`, () => {
			expect(isRequestUnanswered(error)).toBe(true);
		});
	}

	test("is false when the server rejects the request", () => {
		expect(isRequestUnanswered({ code: "BAD_REQUEST", status: 400 })).toBe(false);
	});
});

describe("isRequestInvalid", () => {
	test("is true when the server rejects the request as invalid", () => {
		expect(isRequestInvalid({ code: "BAD_REQUEST", status: 400 })).toBe(true);
	});

	test("is false when the server rejects the request for another reason", () => {
		expect(isRequestInvalid({ code: "NOT_FOUND", status: 404 })).toBe(false);
	});

	test("is false when no response arrives", () => {
		expect(isRequestInvalid(new Error("fetch failed"))).toBe(false);
	});
});
