import { hashInput } from "@aikirun/lib/crypto";
import { withFakeClient } from "@aikirun/testing/client";
import {
	cronScheduleActivateRequestFactory,
	intervalScheduleActivateRequestFactory,
} from "@aikirun/testing/data-factory/api/schedule";
import { cronScheduleFactory, intervalScheduleFactory } from "@aikirun/testing/data-factory/schedule";
import { asOpaquePayload } from "@aikirun/testing/payload";
import type { Client } from "@aikirun/types/client";
import type { ScheduleId } from "@aikirun/types/schedule";
import { INTERNAL } from "@aikirun/types/symbols";
import { ClientHasherMissingError, CodecInitFailedError } from "@aikirun/types/workflow/run";
import { describe, expect, test } from "vitest";

import { attributes } from "./attributes";
import { schedule } from "./schedule";
import { workflow } from "./workflow";

const syncInventoryWorkflow = workflow({ name: "sync-inventory" }).v<{ warehouseId: string }>("1.0.0", {
	handler: async () => {},
});

const workflowRunInput = { warehouseId: "wh-1" };
const workflowRunInputHash = hashInput(workflowRunInput);

const intervalScheduleActivateRequest = intervalScheduleActivateRequestFactory.params({
	workflowName: syncInventoryWorkflow.name,
	workflowVersionId: syncInventoryWorkflow.versionId,
	workflowRunInput: asOpaquePayload(workflowRunInput),
	workflowRunInputHash: { value: workflowRunInputHash },
});
const cronScheduleActivateRequest = cronScheduleActivateRequestFactory.params({
	workflowName: syncInventoryWorkflow.name,
	workflowVersionId: syncInventoryWorkflow.versionId,
	workflowRunInput: asOpaquePayload(workflowRunInput),
	workflowRunInputHash: { value: workflowRunInputHash },
});

describe("schedule", () => {
	describe("activate", () => {
		test("maps the interval to everyMs and carries the overlap policy", () =>
			withFakeClient(async (client) => {
				client.api.schedule.activateV1.once(
					intervalScheduleActivateRequest.build({
						spec: { type: "interval", overlapPolicy: "cancel_previous", everyMs: 5_000 },
					}),
					{ schedule: intervalScheduleFactory.build() }
				);

				await schedule({ type: "interval", every: { seconds: 5 }, overlapPolicy: "cancel_previous" }).activate(
					client,
					syncInventoryWorkflow,
					{ warehouseId: "wh-1" }
				);
			}));

		test("passes a cron spec through unchanged", () =>
			withFakeClient(async (client) => {
				client.api.schedule.activateV1.once(
					cronScheduleActivateRequest.build({
						spec: { type: "cron", expression: "0 * * * *", timezone: "UTC", overlapPolicy: "skip" },
					}),
					{ schedule: cronScheduleFactory.build() }
				);

				await schedule({ type: "cron", expression: "0 * * * *", timezone: "UTC", overlapPolicy: "skip" }).activate(
					client,
					syncInventoryWorkflow,
					{ warehouseId: "wh-1" }
				);
			}));

		test("hashes the plaintext input, then encodes it with the client's codec and declares it applied", () =>
			withFakeClient(async (client) => {
				const encodedInput = asOpaquePayload({ encoded: true });
				client[INTERNAL].codec = {
					encode: async (payload) => {
						expect(payload).toEqual(workflowRunInput);
						return encodedInput;
					},
					decode: async (payload) => payload,
				};
				client.api.schedule.activateV1.once(
					intervalScheduleActivateRequestFactory.build({
						workflowName: syncInventoryWorkflow.name,
						workflowVersionId: syncInventoryWorkflow.versionId,
						workflowRunInput: encodedInput,
						workflowRunInputHash: { value: workflowRunInputHash },
						clientCodecApplied: true,
					}),
					{ schedule: intervalScheduleFactory.build() }
				);

				await schedule({ type: "interval", every: { seconds: 1 } }).activate(
					client,
					syncInventoryWorkflow,
					workflowRunInput
				);
			}));

		test("hashes the input with the client's hasher and declares it applied", () =>
			withFakeClient(async (client) => {
				client[INTERNAL].hasher = {
					hash: async (input) => {
						expect(input).toEqual(workflowRunInput);
						return { value: "client-hash" };
					},
					for: async () => null,
				};
				client.api.schedule.activateV1.once(
					intervalScheduleActivateRequestFactory.build({
						workflowName: syncInventoryWorkflow.name,
						workflowVersionId: syncInventoryWorkflow.versionId,
						workflowRunInput: asOpaquePayload(workflowRunInput),
						workflowRunInputHash: { value: "client-hash" },
						clientHasherApplied: true,
					}),
					{ schedule: intervalScheduleFactory.build() }
				);

				await schedule({ type: "interval", every: { seconds: 1 } }).activate(
					client,
					syncInventoryWorkflow,
					workflowRunInput
				);
			}));

		test("hashes the input with the client's hasher when its hash method is not async", () =>
			withFakeClient(async (client) => {
				client[INTERNAL].hasher = {
					hash: () => ({ value: "client-hash" }),
					for: () => null,
				};
				client.api.schedule.activateV1.once(
					intervalScheduleActivateRequestFactory.build({
						workflowName: syncInventoryWorkflow.name,
						workflowVersionId: syncInventoryWorkflow.versionId,
						workflowRunInput: asOpaquePayload(workflowRunInput),
						workflowRunInputHash: { value: "client-hash" },
						clientHasherApplied: true,
					}),
					{ schedule: intervalScheduleFactory.build() }
				);

				await schedule({ type: "interval", every: { seconds: 1 } }).activate(
					client,
					syncInventoryWorkflow,
					workflowRunInput
				);
			}));

		test("declares the client's hasher not applied when it returns the plain hash", () =>
			withFakeClient(async (client) => {
				const inputHash = { value: workflowRunInputHash, nextValues: ["client-hash"] };
				client[INTERNAL].hasher = { hash: async () => inputHash, for: async () => null };
				client.api.schedule.activateV1.once(
					intervalScheduleActivateRequest.build({ workflowRunInputHash: inputHash, clientHasherApplied: false }),
					{ schedule: intervalScheduleFactory.build() }
				);

				await schedule({ type: "interval", every: { seconds: 1 } }).activate(
					client,
					syncInventoryWorkflow,
					workflowRunInput
				);
			}));

		test("returns a handle carrying the activated schedule id", () =>
			withFakeClient(async (client) => {
				const activatedSchedule = intervalScheduleFactory.build();

				client.api.schedule.activateV1.once(expect.anything(), { schedule: activatedSchedule });

				const handle = await schedule({ type: "interval", every: { seconds: 1 } }).activate(
					client,
					syncInventoryWorkflow,
					{ warehouseId: "wh-1" }
				);

				expect(handle.id).toBe(activatedSchedule.id as ScheduleId);
			}));
	});

	describe("with", () => {
		test("sets the options sent to activate", () =>
			withFakeClient(async (client) => {
				client.api.schedule.activateV1.once(
					intervalScheduleActivateRequest.build({
						options: { reference: { id: "ref-1" } },
					}),
					{ schedule: intervalScheduleFactory.build() }
				);

				await schedule({ type: "interval", every: { seconds: 1 } })
					.with("reference.id", "ref-1")
					.activate(client, syncInventoryWorkflow, { warehouseId: "wh-1" });
			}));
	});

	describe("workflow run options", () => {
		const retryingSyncInventoryWorkflow = workflow({ name: "sync-inventory" }).v<{ warehouseId: string }>("1.0.0", {
			handler: async () => {},
			retry: { type: "fixed", maxAttempts: 5, delayMs: 300 },
		});

		test("carries the workflow's declared retry default", () =>
			withFakeClient(async (client) => {
				client.api.schedule.activateV1.once(
					intervalScheduleActivateRequest.build({
						workflowRunOptions: { retry: { type: "fixed", maxAttempts: 5, delayMs: 300 } },
					}),
					{ schedule: intervalScheduleFactory.build() }
				);

				await schedule({ type: "interval", every: { seconds: 1 } }).activate(client, retryingSyncInventoryWorkflow, {
					warehouseId: "wh-1",
				});
			}));

		test("carries the workflow's own overrides to every fired run", () =>
			withFakeClient(async (client) => {
				client.api.schedule.activateV1.once(
					intervalScheduleActivateRequest.build({
						workflowRunOptions: {
							retry: { type: "exponential", maxAttempts: 3, baseDelayMs: 1_000 },
							pool: "eu",
						},
					}),
					{ schedule: intervalScheduleFactory.build() }
				);

				await schedule({ type: "interval", every: { seconds: 1 } }).activate(
					client,
					syncInventoryWorkflow
						.with("retry", { type: "exponential", maxAttempts: 3, baseDelayMs: 1_000 })
						.with("pool", "eu"),
					{ warehouseId: "wh-1" }
				);
			}));

		test("a workflow override replaces its declared default", () =>
			withFakeClient(async (client) => {
				client.api.schedule.activateV1.once(
					intervalScheduleActivateRequest.build({
						workflowRunOptions: { retry: { type: "exponential", maxAttempts: 3, baseDelayMs: 1_000 } },
					}),
					{ schedule: intervalScheduleFactory.build() }
				);

				await schedule({ type: "interval", every: { seconds: 1 } }).activate(
					client,
					retryingSyncInventoryWorkflow.with("retry", {
						type: "exponential",
						maxAttempts: 3,
						baseDelayMs: 1_000,
					}),
					{ warehouseId: "wh-1" }
				);
			}));

		test("skips the client codec when the workflow sets clientCodecPolicy to skip", () =>
			withFakeClient(async (client) => {
				client[INTERNAL].codec = {
					encode: async () => {
						throw new Error("codec must not run");
					},
					decode: async (payload) => payload,
				};
				client.api.schedule.activateV1.once(
					intervalScheduleActivateRequest.build({
						workflowRunInput: asOpaquePayload(workflowRunInput),
						clientCodecApplied: false,
						workflowRunOptions: { clientCodecPolicy: "skip" },
					}),
					{ schedule: intervalScheduleFactory.build() }
				);

				await schedule({ type: "interval", every: { seconds: 1 } }).activate(
					client,
					syncInventoryWorkflow.with("clientCodecPolicy", "skip"),
					workflowRunInput
				);
			}));

		test("encodes schedule input through the definition codec then the client codec", () =>
			withFakeClient(async (client) => {
				const encodedInput = asOpaquePayload({ client: { def: workflowRunInput } });
				client[INTERNAL].codec = {
					encode: async (payload) => {
						expect(payload).toEqual({ def: workflowRunInput });
						return { client: payload };
					},
					decode: async (payload) => payload,
				};
				const workflowWithCodec = workflow({ name: "sync-inventory-codec" }).v("1.0.0", {
					handler: async (_run, _input: { warehouseId: string }) => {},
					codec: {
						input: () => ({
							encode: async (payload) => {
								expect(payload).toEqual(workflowRunInput);
								return { def: workflowRunInput };
							},
							decode: async (payload) => payload,
						}),
					},
				});
				client.api.schedule.activateV1.once(
					intervalScheduleActivateRequestFactory.build({
						workflowName: workflowWithCodec.name,
						workflowVersionId: workflowWithCodec.versionId,
						workflowRunInput: encodedInput,
						workflowRunInputHash: { value: workflowRunInputHash },
						clientCodecApplied: true,
						definitionInputCodecApplied: true,
					}),
					{ schedule: intervalScheduleFactory.build() }
				);

				await schedule({ type: "interval", every: { seconds: 1 } }).activate(
					client,
					workflowWithCodec,
					workflowRunInput
				);
			}));

		test("throws CodecInitFailedError when the workflow definition input codec factory throws", () =>
			withFakeClient(async (client) => {
				const initError = new Error("input factory failed");
				const workflowWithCodec = workflow({ name: "sync-inventory-codec" }).v("1.0.0", {
					handler: async (_run, _input: { warehouseId: string }) => {},
					codec: {
						input: () => {
							throw initError;
						},
					},
				});

				const activating = schedule({ type: "interval", every: { seconds: 1 } }).activate(
					client,
					workflowWithCodec,
					workflowRunInput
				);
				await expect(activating).rejects.toBeInstanceOf(CodecInitFailedError);
				await expect(activating).rejects.toMatchObject({ cause: initError });
			}));

		test("throws ClientHasherMissingError and does not activate the schedule when the workflow's input codec encrypts and the client has no hasher", () =>
			withFakeClient(async (client) => {
				const workflowWithCodec = workflow({ name: "sync-inventory-codec" }).v("1.0.0", {
					handler: async (_run, _input: { warehouseId: string }) => {},
					codec: {
						input: Object.assign(
							() => ({
								encode: async () => ({ encrypted: "ciphertext" }),
								decode: async () => workflowRunInput,
							}),
							{ encrypts: true as const }
						),
					},
				});

				const activating = schedule({ type: "interval", every: { seconds: 1 } }).activate(
					client,
					workflowWithCodec,
					workflowRunInput
				);
				await expect(activating).rejects.toBeInstanceOf(ClientHasherMissingError);
				await expect(activating).rejects.toMatchObject({
					neededBy: { type: "workflow", name: "sync-inventory-codec", versionId: "1.0.0" },
				});
			}));

		test("activates the schedule when the workflow's input codec encrypts and the client has a hasher", () =>
			withFakeClient(async (client) => {
				client[INTERNAL].hasher = { hash: async () => ({ value: "client-hash" }), for: async () => null };
				const workflowWithCodec = workflow({ name: "sync-inventory-codec" }).v("1.0.0", {
					handler: async (_run, _input: { warehouseId: string }) => {},
					codec: {
						input: Object.assign(
							() => ({
								encode: async () => ({ encrypted: "ciphertext" }),
								decode: async () => workflowRunInput,
							}),
							{ encrypts: true as const }
						),
					},
				});
				client.api.schedule.activateV1.once(
					intervalScheduleActivateRequestFactory.build({
						workflowName: workflowWithCodec.name,
						workflowVersionId: workflowWithCodec.versionId,
						workflowRunInput: asOpaquePayload({ encrypted: "ciphertext" }),
						workflowRunInputHash: { value: "client-hash" },
						clientHasherApplied: true,
						definitionInputCodecApplied: true,
					}),
					{ schedule: intervalScheduleFactory.build() }
				);

				await schedule({ type: "interval", every: { seconds: 1 } }).activate(
					client,
					workflowWithCodec,
					workflowRunInput
				);
			}));
	});

	describe("handle operations", () => {
		test("pause calls pauseV1 with the schedule id", () =>
			withFakeClient(async (client) => {
				const activatedSchedule = intervalScheduleFactory.build();

				client.api.schedule.activateV1.once(expect.anything(), { schedule: activatedSchedule });
				client.api.schedule.pauseV1.once({ id: activatedSchedule.id });

				const handle = await schedule({ type: "interval", every: { seconds: 1 } }).activate(
					client,
					syncInventoryWorkflow,
					{ warehouseId: "wh-1" }
				);
				await handle.pause();
			}));

		test("resume calls resumeV1 with the schedule id", () =>
			withFakeClient(async (client) => {
				const activatedSchedule = intervalScheduleFactory.build();

				client.api.schedule.activateV1.once(expect.anything(), { schedule: activatedSchedule });
				client.api.schedule.resumeV1.once({ id: activatedSchedule.id });

				const handle = await schedule({ type: "interval", every: { seconds: 1 } }).activate(
					client,
					syncInventoryWorkflow,
					{ warehouseId: "wh-1" }
				);
				await handle.resume();
			}));

		test("deactivate calls deactivateV1 with the schedule id", () =>
			withFakeClient(async (client) => {
				const activatedSchedule = intervalScheduleFactory.build();

				client.api.schedule.activateV1.once(expect.anything(), { schedule: activatedSchedule });
				client.api.schedule.deactivateV1.once({ id: activatedSchedule.id });

				const handle = await schedule({ type: "interval", every: { seconds: 1 } }).activate(
					client,
					syncInventoryWorkflow,
					{ warehouseId: "wh-1" }
				);
				await handle.deactivate();
			}));
	});
});

// Compile-time guarantees, never executed. Each `@ts-expect-error` fails the build if its error stops
// being reported, so they hold the run/start option split in place.
async function _startConfiguredWorkflowIsNotSchedulable(client: Client<null>) {
	await schedule({ type: "interval", every: { seconds: 1 } }).activate(
		client,
		// @ts-expect-error a schedule mints many runs, so a workflow bound to one start cannot back one
		syncInventoryWorkflow.with("reference.id", "one-off"),
		{ warehouseId: "wh-1" }
	);

	await schedule({ type: "interval", every: { seconds: 1 } }).activate(
		client,
		// @ts-expect-error a schedule cannot set attributes on the runs it creates yet
		syncInventoryWorkflow.with("attributes", attributes({ customer: "string" }).from({ customer: "abc" })),
		{ warehouseId: "wh-1" }
	);

	await schedule({ type: "interval", every: { seconds: 1 } }).activate(
		client,
		syncInventoryWorkflow.with("pool", "tenant-acme"),
		{ warehouseId: "wh-1" }
	);
}
