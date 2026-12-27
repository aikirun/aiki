import { ulid } from "ulidx";
import { describe, expect, test } from "vitest";

import { ATTRIBUTE_COLUMN_POSITIONS } from "../../../lib/attribute";
import { withFakeClock } from "../../../testing/clock";
import { namespaceRequestContextFactory } from "../../../testing/data-factory/middleware/context";
import { createServiceHarness } from "../../../testing/harness";
import { allowsConcurrentWriteTransactions } from "../../../testing/infra/db/transaction";
import { seedActiveAttribute, seedInactiveAttribute } from "../../../testing/seed/attribute";

const withHarness = createServiceHarness();

const ONE_HOUR_MS = 60 * 60 * 1_000;

describe("attribute definition repository", () => {
	describe("getByName", () => {
		test("finds a name in its namespace, and returns null from another namespace or for an unknown name", () =>
			withHarness(async ({ context, repos }) => {
				await seedActiveAttribute({ namespaceRequestContext: context, repos }, { name: "customer", type: "string" });
				const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;

				expect(await repos.attributeDefinition.getByName(context.namespaceId, "customer")).toEqual(
					expect.objectContaining({
						namespaceId: context.namespaceId,
						name: "customer",
						type: "string",
						status: "active",
					})
				);
				expect(await repos.attributeDefinition.getByName(otherNamespaceId, "customer")).toBeNull();
				expect(await repos.attributeDefinition.getByName(context.namespaceId, "region")).toBeNull();
			}));
	});

	describe("listByNames", () => {
		test("returns only the requested names of the namespace", () =>
			withHarness(async ({ context, repos }) => {
				const customer = await seedActiveAttribute(
					{ namespaceRequestContext: context, repos },
					{ name: "customer", type: "string" }
				);
				await seedActiveAttribute({ namespaceRequestContext: context, repos }, { name: "region", type: "string" });
				await seedActiveAttribute({ repos }, { name: "customer", type: "string" });

				expect(await repos.attributeDefinition.listByNames(context.namespaceId, ["customer", "reviewed"])).toEqual([
					customer,
				]);
			}));
	});

	describe("listNamed", () => {
		test("starts after the cursor's name, even when no definition has that name", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const deps = { namespaceRequestContext: context, repos };
				const reviewed = await seedActiveAttribute(deps, { name: "reviewed", type: "boolean" });
				await seedActiveAttribute(deps, { name: "channel", type: "string" });
				const region = await seedActiveAttribute(deps, { name: "region", type: "string" });

				expect(
					await repos.attributeDefinition.listNamed(namespaceId, { limit: 10, cursor: { name: "customer" } })
				).toEqual([region, reviewed]);
				expect(
					await repos.attributeDefinition.listNamed(namespaceId, { limit: 10, cursor: { name: "region" } })
				).toEqual([reviewed]);
			}));
	});

	describe("createIfMissing", () => {
		test("adds the missing columns as free ones and leaves an existing one as it is", () =>
			withHarness(async ({ context: { namespaceId }, repos }) => {
				await repos.attributeDefinition.createIfMissing(namespaceId, [{ id: ulid(), type: "string", columnNumber: 1 }]);
				const existingColumns = await repos.attributeDefinition.list(namespaceId);
				const secondStringColumn = { id: ulid(), type: "string" as const, columnNumber: 2 };

				await repos.attributeDefinition.createIfMissing(namespaceId, [
					secondStringColumn,
					{ id: ulid(), type: "string", columnNumber: 1 },
				]);

				expect(await repos.attributeDefinition.list(namespaceId)).toEqual([
					...existingColumns,
					expect.objectContaining({ ...secondStringColumn, name: null, status: null }),
				]);
			}));
	});

	describe("list", () => {
		// Selects and inserts have to lock rows in the same order, or they can deadlock.
		test.skipIf(!allowsConcurrentWriteTransactions())("sorts the columns as an insert does", () =>
			withHarness(async ({ context, repos }) => {
				await seedActiveAttribute({ namespaceRequestContext: context, repos }, { name: "reviewed", type: "boolean" });

				const columns = await repos.attributeDefinition.list(context.namespaceId);

				expect(columns.map(({ type, columnNumber }) => ({ type, columnNumber }))).toEqual(ATTRIBUTE_COLUMN_POSITIONS);
			})
		);
	});

	describe("activate", () => {
		test("names a free column and makes an inactive name active, and leaves the rest as they are", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const deps = { namespaceRequestContext: context, repos };
				const channel = await seedInactiveAttribute(deps, { name: "channel", type: "string" });
				const customer = await seedInactiveAttribute(deps, { name: "customer", type: "string" });
				const otherNamespaceContext = namespaceRequestContextFactory.build();
				const customerInOtherNamespace = await seedInactiveAttribute(
					{ namespaceRequestContext: otherNamespaceContext, repos },
					{ name: "customer", type: "string" }
				);
				const freeColumn = (await repos.attributeDefinition.list(namespaceId)).find(({ type }) => type === "boolean");
				if (!freeColumn) {
					throw new Error("Expected a free boolean column");
				}

				await repos.attributeDefinition.activate(namespaceId, [
					{ id: freeColumn.id, type: "boolean", columnNumber: freeColumn.columnNumber, name: "reviewed" },
					{ id: customer.id, type: "string", columnNumber: customer.columnNumber, name: "customer" },
				]);

				expect(await repos.attributeDefinition.listNamed(namespaceId, { limit: 10 })).toEqual([
					channel,
					expect.objectContaining({ id: customer.id, name: "customer", status: "active" }),
					expect.objectContaining({ id: freeColumn.id, name: "reviewed", type: "boolean", status: "active" }),
				]);
				expect(await repos.attributeDefinition.getByName(otherNamespaceContext.namespaceId, "customer")).toEqual(
					customerInOtherNamespace
				);
			}));
	});

	describe("deactivateByName", () => {
		test("makes the name inactive in its own namespace only", () =>
			withHarness(async ({ context, repos }) => {
				const otherNamespaceContext = namespaceRequestContextFactory.build();
				const customer = await seedActiveAttribute(
					{ namespaceRequestContext: context, repos },
					{ name: "customer", type: "string" }
				);
				const customerInOtherNamespace = await seedActiveAttribute(
					{ namespaceRequestContext: otherNamespaceContext, repos },
					{ name: "customer", type: "string" }
				);

				await repos.attributeDefinition.deactivateByName(context.namespaceId, "customer");

				expect(await repos.attributeDefinition.getByName(context.namespaceId, "customer")).toEqual(
					expect.objectContaining({ id: customer.id, status: "inactive" })
				);
				expect(await repos.attributeDefinition.getByName(otherNamespaceContext.namespaceId, "customer")).toEqual(
					customerInOtherNamespace
				);
			}));

		test("leaves a name that is already inactive as it is", () =>
			withHarness(async ({ context, repos }) => {
				const customer = await seedInactiveAttribute(
					{ namespaceRequestContext: context, repos },
					{ name: "customer", type: "string" }
				);

				await withFakeClock(Date.now() + ONE_HOUR_MS, () =>
					repos.attributeDefinition.deactivateByName(context.namespaceId, "customer")
				);

				expect(await repos.attributeDefinition.getByName(context.namespaceId, "customer")).toEqual(customer);
			}));
	});

	describe("releaseColumnByName", () => {
		test("releases the column of the name in its own namespace only", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const otherNamespaceContext = namespaceRequestContextFactory.build();
				const customer = await seedActiveAttribute(
					{ namespaceRequestContext: context, repos },
					{ name: "customer", type: "string" }
				);
				const customerInOtherNamespace = await seedActiveAttribute(
					{ namespaceRequestContext: otherNamespaceContext, repos },
					{ name: "customer", type: "string" }
				);

				await repos.attributeDefinition.releaseColumnByName(namespaceId, "customer");

				expect(await repos.attributeDefinition.list(namespaceId)).toContainEqual(
					expect.objectContaining({ id: customer.id, name: null, status: null })
				);
				expect(await repos.attributeDefinition.getByName(otherNamespaceContext.namespaceId, "customer")).toEqual(
					customerInOtherNamespace
				);
			}));
	});
});
