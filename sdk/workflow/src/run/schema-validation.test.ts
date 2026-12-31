import { withFakeClient } from "@aikirun/testing/client";
import { runningWorkflowRunRecordFactory } from "@aikirun/testing/data-factory/workflow/run";
import { WorkflowRunFailedError } from "@aikirun/types/workflow/run";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { describe, expect, test, vi } from "vitest";

import { workflowRunHandle } from "./handle/workflow-run";
import { validateWithSchema } from "./schema-validation";

describe("validateWithSchema", () => {
	test("returns a sync validator's value directly, without wrapping it in a promise", () =>
		withFakeClient(async (client) => {
			const record = runningWorkflowRunRecordFactory.build();
			const handle = workflowRunHandle(client, record);
			const toUpperCase: StandardSchemaV1<string> = {
				"~standard": {
					version: 1,
					vendor: "test",
					validate: (value) => ({ value: String(value).toUpperCase() }),
				},
			};

			const result = validateWithSchema(handle, toUpperCase, "lagos", client.logger, "Invalid test data");

			expect(result instanceof Promise).toBe(false);
			expect(result).toBe("LAGOS");
		}));

	test("fails the run with cause self and throws WorkflowRunFailedError when a sync validator rejects", () =>
		withFakeClient(async (client) => {
			const record = runningWorkflowRunRecordFactory.build();
			const handle = workflowRunHandle(client, record);
			const alwaysInvalid: StandardSchemaV1<string> = {
				"~standard": {
					version: 1,
					vendor: "test",
					validate: () => ({ issues: [{ message: "invalid data" }] }),
				},
			};

			client.api.workflowRun.transitionStateV1.once(
				{
					type: "optimistic",
					id: record.id,
					state: {
						status: "failed",
						cause: "self",
						error: {
							name: "SchemaValidationError",
							message: JSON.stringify([{ message: "invalid data" }]),
						},
					},
					expectedRevision: record.revision,
				},
				{ revision: record.revision, state: record.state, attempts: record.attempts }
			);

			await expect(
				validateWithSchema(handle, alwaysInvalid, "anything", client.logger, "Invalid test data")
			).rejects.toBeInstanceOf(WorkflowRunFailedError);
		}));

	test("saves only each issue's message and path as the run's error", () =>
		withFakeClient(async (client) => {
			const record = runningWorkflowRunRecordFactory.build();
			const handle = workflowRunHandle(client, record);
			const rejectsEmail: StandardSchemaV1<string> = {
				"~standard": {
					version: 1,
					vendor: "test",
					validate: () => ({
						issues: [
							{
								message: "Invalid email",
								input: "jane.doe@example",
								path: [{ key: "contact", input: { contact: { email: "jane.doe@example" } } }, "email"],
							},
						],
					}),
				},
			};

			client.api.workflowRun.transitionStateV1.once(
				{
					type: "optimistic",
					id: record.id,
					state: {
						status: "failed",
						cause: "self",
						error: {
							name: "SchemaValidationError",
							message: JSON.stringify([{ message: "Invalid email", path: ["contact", "email"] }]),
						},
					},
					expectedRevision: record.revision,
				},
				{ revision: record.revision, state: record.state, attempts: record.attempts }
			);

			await expect(
				validateWithSchema(handle, rejectsEmail, "jane.doe@example", client.logger, "Invalid test data")
			).rejects.toBeInstanceOf(WorkflowRunFailedError);
		}));

	test("logs only each issue's message and path", () =>
		withFakeClient(async (client) => {
			const record = runningWorkflowRunRecordFactory.build();
			const handle = workflowRunHandle(client, record);
			const rejectsEmail: StandardSchemaV1<string> = {
				"~standard": {
					version: 1,
					vendor: "test",
					validate: () => ({
						issues: [
							{
								message: "Invalid email",
								input: "jane.doe@example",
								path: [{ key: "contact", input: { contact: { email: "jane.doe@example" } } }, "email"],
							},
						],
					}),
				},
			};
			const errorLog = vi.spyOn(client.logger, "error");

			client.api.workflowRun.transitionStateV1.once(
				{
					type: "optimistic",
					id: record.id,
					state: {
						status: "failed",
						cause: "self",
						error: {
							name: "SchemaValidationError",
							message: JSON.stringify([{ message: "Invalid email", path: ["contact", "email"] }]),
						},
					},
					expectedRevision: record.revision,
				},
				{ revision: record.revision, state: record.state, attempts: record.attempts }
			);

			await expect(
				validateWithSchema(handle, rejectsEmail, "jane.doe@example", client.logger, "Invalid test data")
			).rejects.toBeInstanceOf(WorkflowRunFailedError);

			expect(errorLog.mock.calls).toEqual([
				["Invalid test data", { "aiki.issues": [{ message: "Invalid email", path: ["contact", "email"] }] }],
			]);
		}));

	test("resolves an async validator's value", () =>
		withFakeClient(async (client) => {
			const record = runningWorkflowRunRecordFactory.build();
			const handle = workflowRunHandle(client, record);
			const toUpperCaseAsync: StandardSchemaV1<string> = {
				"~standard": {
					version: 1,
					vendor: "test",
					validate: async (value) => ({ value: String(value).toUpperCase() }),
				},
			};

			expect(await validateWithSchema(handle, toUpperCaseAsync, "lagos", client.logger, "Invalid test data")).toBe(
				"LAGOS"
			);
		}));

	test("fails the run with cause self and throws WorkflowRunFailedError when an async validator rejects", () =>
		withFakeClient(async (client) => {
			const record = runningWorkflowRunRecordFactory.build();
			const handle = workflowRunHandle(client, record);
			const alwaysInvalidAsync: StandardSchemaV1<string> = {
				"~standard": {
					version: 1,
					vendor: "test",
					validate: async () => ({ issues: [{ message: "invalid data" }] }),
				},
			};

			client.api.workflowRun.transitionStateV1.once(
				{
					type: "optimistic",
					id: record.id,
					state: {
						status: "failed",
						cause: "self",
						error: {
							name: "SchemaValidationError",
							message: JSON.stringify([{ message: "invalid data" }]),
						},
					},
					expectedRevision: record.revision,
				},
				{ revision: record.revision, state: record.state, attempts: record.attempts }
			);

			await expect(
				validateWithSchema(handle, alwaysInvalidAsync, "anything", client.logger, "Invalid test data")
			).rejects.toBeInstanceOf(WorkflowRunFailedError);
		}));
});
