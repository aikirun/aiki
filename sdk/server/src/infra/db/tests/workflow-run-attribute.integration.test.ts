import { describe, expect, test } from "vitest";

import { namespaceRequestContextFactory } from "../../../testing/data-factory/middleware/context";
import { createServiceHarness } from "../../../testing/harness";
import { seedActiveAttribute } from "../../../testing/seed/attribute";
import { seedScheduledRun } from "../../../testing/seed/run";
import type { AttributeDefinitionRow } from "../types/attribute-definition";

const withHarness = createServiceHarness();

function textEntry(definition: AttributeDefinitionRow, textValue: string) {
	return { attributeDefinitionId: definition.id, type: "text" as const, textValue, booleanValue: null };
}

function booleanEntry(definition: AttributeDefinitionRow, booleanValue: boolean) {
	return { attributeDefinitionId: definition.id, type: "boolean" as const, textValue: null, booleanValue };
}

describe("workflow run attribute repository", () => {
	describe("listByWorkflowRunId", () => {
		test("returns the run's attributes sorted by attribute name, and none from another namespace", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const deps = { namespaceRequestContext: context, repos };
				const reviewed = await seedActiveAttribute(deps, { name: "reviewed", type: "boolean" });
				const customer = await seedActiveAttribute(deps, { name: "customer", type: "text" });
				const { runId } = await seedScheduledRun(deps);
				const { runId: otherRunId } = await seedScheduledRun(deps);
				await repos.workflowRunAttribute.upsert(namespaceId, {
					workflowRunId: runId,
					entries: [booleanEntry(reviewed, false), textEntry(customer, "abc")],
				});
				await repos.workflowRunAttribute.upsert(namespaceId, {
					workflowRunId: otherRunId,
					entries: [textEntry(customer, "xyz")],
				});
				const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;

				expect(await repos.workflowRunAttribute.listByWorkflowRunId(namespaceId, runId)).toEqual([
					{ name: "customer", type: "text", textValue: "abc", booleanValue: null },
					{ name: "reviewed", type: "boolean", textValue: null, booleanValue: false },
				]);
				expect(await repos.workflowRunAttribute.listByWorkflowRunId(otherNamespaceId, runId)).toEqual([]);
			}));
	});

	describe("existsByDefinitionId", () => {
		test("is true only for a definition that a run of the namespace has", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const deps = { namespaceRequestContext: context, repos };
				const customer = await seedActiveAttribute(deps, { name: "customer", type: "text" });
				const region = await seedActiveAttribute(deps, { name: "region", type: "text" });
				const { runId } = await seedScheduledRun(deps);
				await repos.workflowRunAttribute.upsert(namespaceId, {
					workflowRunId: runId,
					entries: [textEntry(customer, "abc")],
				});
				const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;

				expect(await repos.workflowRunAttribute.existsByDefinitionId(namespaceId, customer.id)).toBe(true);
				expect(await repos.workflowRunAttribute.existsByDefinitionId(namespaceId, region.id)).toBe(false);
				expect(await repos.workflowRunAttribute.existsByDefinitionId(otherNamespaceId, customer.id)).toBe(false);
			}));
	});

	describe("upsert", () => {
		test("replaces the values the run has, adds the missing ones, and leaves the rest and other runs as they are", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const deps = { namespaceRequestContext: context, repos };
				const customer = await seedActiveAttribute(deps, { name: "customer", type: "text" });
				const region = await seedActiveAttribute(deps, { name: "region", type: "text" });
				const reviewed = await seedActiveAttribute(deps, { name: "reviewed", type: "boolean" });
				const urgent = await seedActiveAttribute(deps, { name: "urgent", type: "boolean" });
				const { runId } = await seedScheduledRun(deps);
				const { runId: otherRunId } = await seedScheduledRun(deps);
				for (const id of [runId, otherRunId]) {
					await repos.workflowRunAttribute.upsert(namespaceId, {
						workflowRunId: id,
						entries: [textEntry(customer, "abc"), textEntry(region, "eu"), booleanEntry(reviewed, false)],
					});
				}
				const otherRunAttributes = await repos.workflowRunAttribute.listByWorkflowRunId(namespaceId, otherRunId);

				await repos.workflowRunAttribute.upsert(namespaceId, {
					workflowRunId: runId,
					entries: [booleanEntry(urgent, true), booleanEntry(reviewed, true), textEntry(customer, "xyz")],
				});

				expect(await repos.workflowRunAttribute.listByWorkflowRunId(namespaceId, runId)).toEqual([
					{ name: "customer", type: "text", textValue: "xyz", booleanValue: null },
					{ name: "region", type: "text", textValue: "eu", booleanValue: null },
					{ name: "reviewed", type: "boolean", textValue: null, booleanValue: true },
					{ name: "urgent", type: "boolean", textValue: null, booleanValue: true },
				]);
				expect(await repos.workflowRunAttribute.listByWorkflowRunId(namespaceId, otherRunId)).toEqual(
					otherRunAttributes
				);
			}));

		test("refuses a type that is not the definition's", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const deps = { namespaceRequestContext: context, repos };
				const customer = await seedActiveAttribute(deps, { name: "customer", type: "text" });
				const { runId } = await seedScheduledRun(deps);

				await expect(
					repos.workflowRunAttribute.upsert(namespaceId, {
						workflowRunId: runId,
						entries: [booleanEntry(customer, true)],
					})
				).rejects.toThrow();

				expect(await repos.workflowRunAttribute.listByWorkflowRunId(namespaceId, runId)).toEqual([]);
			}));
	});

	describe("deleteByDefinitionIds", () => {
		test("deletes the given attributes from the run only, and only in its own namespace", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const deps = { namespaceRequestContext: context, repos };
				const customer = await seedActiveAttribute(deps, { name: "customer", type: "text" });
				const region = await seedActiveAttribute(deps, { name: "region", type: "text" });
				const { runId } = await seedScheduledRun(deps);
				const { runId: otherRunId } = await seedScheduledRun(deps);
				for (const id of [runId, otherRunId]) {
					await repos.workflowRunAttribute.upsert(namespaceId, {
						workflowRunId: id,
						entries: [textEntry(customer, "abc"), textEntry(region, "eu")],
					});
				}
				const attributesBefore = await repos.workflowRunAttribute.listByWorkflowRunId(namespaceId, runId);
				const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;

				await repos.workflowRunAttribute.deleteByDefinitionIds(otherNamespaceId, {
					workflowRunId: runId,
					attributeDefinitionIds: [customer.id],
				});
				expect(await repos.workflowRunAttribute.listByWorkflowRunId(namespaceId, runId)).toEqual(attributesBefore);

				await repos.workflowRunAttribute.deleteByDefinitionIds(namespaceId, {
					workflowRunId: runId,
					attributeDefinitionIds: [customer.id],
				});
				expect(await repos.workflowRunAttribute.listByWorkflowRunId(namespaceId, runId)).toEqual([
					{ name: "region", type: "text", textValue: "eu", booleanValue: null },
				]);
				expect(await repos.workflowRunAttribute.listByWorkflowRunId(namespaceId, otherRunId)).toEqual(attributesBefore);
			}));
	});
});
