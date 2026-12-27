import { describe, expect, test } from "vitest";

import { ATTRIBUTE_COLUMNS } from "../../../lib/attribute";
import { namespaceRequestContextFactory } from "../../../testing/data-factory/middleware/context";
import { createServiceHarness } from "../../../testing/harness";
import { seedActiveAttribute } from "../../../testing/seed/attribute";
import { seedScheduledRun } from "../../../testing/seed/run";

const withHarness = createServiceHarness();

describe("workflow run attribute repository", () => {
	describe("getWithDefinitions", () => {
		test("returns the run's values with the namespace's named definitions, sorted by name", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const deps = { namespaceRequestContext: context, repos };
				const reviewed = await seedActiveAttribute(deps, { name: "reviewed", type: "boolean" });
				const customer = await seedActiveAttribute(deps, { name: "customer", type: "string" });
				await seedActiveAttribute({ repos }, { name: "region", type: "string" });
				const { runId } = await seedScheduledRun(deps);
				const { runId: otherRunId } = await seedScheduledRun(deps);
				await repos.workflowRunAttribute.upsert(namespaceId, { workflowRunId: runId, values: { string1: "abc" } });
				await repos.workflowRunAttribute.upsert(namespaceId, { workflowRunId: otherRunId, values: { string1: "xyz" } });

				expect(await repos.workflowRunAttribute.getWithDefinitions(namespaceId, runId)).toEqual({
					values: expect.objectContaining({ string1: "abc", boolean1: null }),
					definitions: [customer, reviewed],
				});
			}));

		test("returns every column as null for a run whose attributes were all removed", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const deps = { namespaceRequestContext: context, repos };
				const customer = await seedActiveAttribute(deps, { name: "customer", type: "string" });
				const { runId } = await seedScheduledRun(deps);
				await repos.workflowRunAttribute.upsert(namespaceId, { workflowRunId: runId, values: { string1: "abc" } });
				await repos.workflowRunAttribute.clearColumns(namespaceId, { workflowRunId: runId, columns: ["string1"] });

				expect(await repos.workflowRunAttribute.getWithDefinitions(namespaceId, runId)).toEqual({
					values: Object.fromEntries(
						[...ATTRIBUTE_COLUMNS.string, ...ATTRIBUTE_COLUMNS.boolean].map((column) => [column, null])
					),
					definitions: [customer],
				});
			}));

		test("returns null for a run that never had an attribute, and from another namespace", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const deps = { namespaceRequestContext: context, repos };
				const otherNamespaceContext = namespaceRequestContextFactory.build();
				await seedActiveAttribute(deps, { name: "customer", type: "string" });
				await seedActiveAttribute(
					{ namespaceRequestContext: otherNamespaceContext, repos },
					{ name: "customer", type: "string" }
				);
				const { runId } = await seedScheduledRun(deps);
				const { runId: runIdWithoutAttributes } = await seedScheduledRun(deps);
				await repos.workflowRunAttribute.upsert(namespaceId, { workflowRunId: runId, values: { string1: "abc" } });

				expect(await repos.workflowRunAttribute.getWithDefinitions(namespaceId, runIdWithoutAttributes)).toBeNull();
				expect(
					await repos.workflowRunAttribute.getWithDefinitions(otherNamespaceContext.namespaceId, runId)
				).toBeNull();
			}));
	});

	describe("isColumnInUse", () => {
		test("is true only for a column that a run of the namespace has a value in, false included", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const { runId } = await seedScheduledRun({ namespaceRequestContext: context, repos });
				await repos.workflowRunAttribute.upsert(namespaceId, { workflowRunId: runId, values: { boolean2: false } });
				const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;

				expect(await repos.workflowRunAttribute.isColumnInUse(namespaceId, "boolean2")).toBe(true);
				expect(await repos.workflowRunAttribute.isColumnInUse(namespaceId, "boolean1")).toBe(false);
				expect(await repos.workflowRunAttribute.isColumnInUse(otherNamespaceId, "boolean2")).toBe(false);
			}));
	});

	describe("upsert", () => {
		test("writes the given columns, and leaves the run's other columns and other runs as they are", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const deps = { namespaceRequestContext: context, repos };
				await seedActiveAttribute(deps, { name: "customer", type: "string" });
				const { runId } = await seedScheduledRun(deps);
				const { runId: otherRunId } = await seedScheduledRun(deps);
				for (const id of [runId, otherRunId]) {
					await repos.workflowRunAttribute.upsert(namespaceId, {
						workflowRunId: id,
						values: { string1: "abc", string10: "eu", boolean1: false },
					});
				}

				await repos.workflowRunAttribute.upsert(namespaceId, {
					workflowRunId: runId,
					values: { string1: "xyz", boolean1: true, boolean3: true },
				});

				expect(await repos.workflowRunAttribute.getWithDefinitions(namespaceId, runId)).toEqual(
					expect.objectContaining({
						values: expect.objectContaining({ string1: "xyz", string10: "eu", boolean1: true, boolean3: true }),
					})
				);
				expect(await repos.workflowRunAttribute.getWithDefinitions(namespaceId, otherRunId)).toEqual(
					expect.objectContaining({
						values: expect.objectContaining({ string1: "abc", string10: "eu", boolean1: false, boolean3: null }),
					})
				);
			}));
	});

	describe("clearColumns", () => {
		test("removes the values in the given columns from the run only, and only in its own namespace", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const deps = { namespaceRequestContext: context, repos };
				await seedActiveAttribute(deps, { name: "customer", type: "string" });
				const { runId } = await seedScheduledRun(deps);
				const { runId: otherRunId } = await seedScheduledRun(deps);
				for (const id of [runId, otherRunId]) {
					await repos.workflowRunAttribute.upsert(namespaceId, {
						workflowRunId: id,
						values: { string1: "abc", string2: "eu", boolean1: true },
					});
				}
				const valuesBefore = expect.objectContaining({ string1: "abc", string2: "eu", boolean1: true });
				const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;

				await repos.workflowRunAttribute.clearColumns(otherNamespaceId, { workflowRunId: runId, columns: ["string1"] });
				expect(await repos.workflowRunAttribute.getWithDefinitions(namespaceId, runId)).toEqual(
					expect.objectContaining({ values: valuesBefore })
				);

				await repos.workflowRunAttribute.clearColumns(namespaceId, {
					workflowRunId: runId,
					columns: ["string1", "boolean1"],
				});
				expect(await repos.workflowRunAttribute.getWithDefinitions(namespaceId, runId)).toEqual(
					expect.objectContaining({ values: expect.objectContaining({ string1: null, string2: "eu", boolean1: null }) })
				);
				expect(await repos.workflowRunAttribute.getWithDefinitions(namespaceId, otherRunId)).toEqual(
					expect.objectContaining({ values: valuesBefore })
				);
			}));
	});
});
