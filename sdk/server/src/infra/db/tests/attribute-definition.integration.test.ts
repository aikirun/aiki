import { ulid } from "ulidx";
import { describe, expect, test } from "vitest";

import { withFakeClock } from "../../../testing/clock";
import { namespaceRequestContextFactory } from "../../../testing/data-factory/middleware/context";
import { createServiceHarness } from "../../../testing/harness";
import { insertSystemAttributeDefinition } from "../../../testing/infra/db/attribute-definition";
import { seedActiveAttribute, seedInactiveAttribute } from "../../../testing/seed/attribute";

const withHarness = createServiceHarness();

const ONE_HOUR_MS = 60 * 60 * 1_000;

describe("attribute definition repository", () => {
	describe("getByName", () => {
		test("finds a name in its namespace, and returns null from another namespace or for an unknown name", () =>
			withHarness(async ({ context, repos }) => {
				await seedActiveAttribute({ namespaceRequestContext: context, repos }, { name: "customer", type: "text" });
				const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;

				expect(await repos.attributeDefinition.getByName(context.namespaceId, "customer")).toEqual(
					expect.objectContaining({
						namespaceId: context.namespaceId,
						name: "customer",
						type: "text",
						status: "active",
					})
				);
				expect(await repos.attributeDefinition.getByName(otherNamespaceId, "customer")).toBeNull();
				expect(await repos.attributeDefinition.getByName(context.namespaceId, "region")).toBeNull();
			}));

		test("does not find a system attribute", () =>
			withHarness(async ({ context: { namespaceId }, db, repos }) => {
				await insertSystemAttributeDefinition(db, { id: ulid(), name: "customer", type: "text" });

				expect(await repos.attributeDefinition.getByName(namespaceId, "customer")).toBeNull();
			}));
	});

	describe("listByNames", () => {
		test("returns only the requested names of the namespace", () =>
			withHarness(async ({ context, db, repos }) => {
				const customer = await seedActiveAttribute(
					{ namespaceRequestContext: context, repos },
					{ name: "customer", type: "text" }
				);
				await seedActiveAttribute({ namespaceRequestContext: context, repos }, { name: "region", type: "text" });
				await seedActiveAttribute({ repos }, { name: "customer", type: "text" });
				await insertSystemAttributeDefinition(db, { id: ulid(), name: "customer", type: "text" });

				expect(await repos.attributeDefinition.listByNames(context.namespaceId, ["customer", "reviewed"])).toEqual([
					customer,
				]);
			}));
	});

	describe("list", () => {
		test("starts after the cursor's name, even when no definition has that name", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const deps = { namespaceRequestContext: context, repos };
				const reviewed = await seedActiveAttribute(deps, { name: "reviewed", type: "boolean" });
				await seedActiveAttribute(deps, { name: "channel", type: "text" });
				const region = await seedActiveAttribute(deps, { name: "region", type: "text" });

				expect(await repos.attributeDefinition.list(namespaceId, { limit: 10, cursor: { name: "customer" } })).toEqual([
					region,
					reviewed,
				]);
				expect(await repos.attributeDefinition.list(namespaceId, { limit: 10, cursor: { name: "region" } })).toEqual([
					reviewed,
				]);
			}));
	});

	describe("createIfMissing", () => {
		test("creates the missing names and leaves an existing one as it is", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const customer = await seedInactiveAttribute(
					{ namespaceRequestContext: context, repos },
					{ name: "customer", type: "text" }
				);
				const region = { id: ulid(), name: "region", type: "text" as const, status: "active" as const };

				await repos.attributeDefinition.createIfMissing(namespaceId, [
					region,
					{ id: ulid(), name: "customer", type: "boolean", status: "active" },
				]);

				expect(await repos.attributeDefinition.list(namespaceId, { limit: 10 })).toEqual([
					customer,
					expect.objectContaining(region),
				]);
			}));
	});

	describe("activate", () => {
		test("makes the given inactive definitions active, and leaves active ones and the rest as they are", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const deps = { namespaceRequestContext: context, repos };
				const channel = await seedInactiveAttribute(deps, { name: "channel", type: "text" });
				const customer = await seedInactiveAttribute(deps, { name: "customer", type: "text" });
				const region = await seedActiveAttribute(deps, { name: "region", type: "text" });

				await withFakeClock(Date.now() + ONE_HOUR_MS, () =>
					repos.attributeDefinition.activate(namespaceId, [customer.id, region.id])
				);

				expect(await repos.attributeDefinition.list(namespaceId, { limit: 10 })).toEqual([
					channel,
					expect.objectContaining({ id: customer.id, status: "active" }),
					region,
				]);
			}));

		test("leaves a definition of another namespace as it is", () =>
			withHarness(async ({ context, repos }) => {
				const customer = await seedInactiveAttribute(
					{ namespaceRequestContext: context, repos },
					{ name: "customer", type: "text" }
				);
				const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;

				await repos.attributeDefinition.activate(otherNamespaceId, [customer.id]);

				expect(await repos.attributeDefinition.getByName(context.namespaceId, "customer")).toEqual(customer);
			}));
	});

	describe("deactivateByName", () => {
		test("makes the name inactive in its own namespace only", () =>
			withHarness(async ({ context, repos }) => {
				const otherNamespaceContext = namespaceRequestContextFactory.build();
				const customer = await seedActiveAttribute(
					{ namespaceRequestContext: context, repos },
					{ name: "customer", type: "text" }
				);
				const customerInOtherNamespace = await seedActiveAttribute(
					{ namespaceRequestContext: otherNamespaceContext, repos },
					{ name: "customer", type: "text" }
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
					{ name: "customer", type: "text" }
				);

				await withFakeClock(Date.now() + ONE_HOUR_MS, () =>
					repos.attributeDefinition.deactivateByName(context.namespaceId, "customer")
				);

				expect(await repos.attributeDefinition.getByName(context.namespaceId, "customer")).toEqual(customer);
			}));
	});

	describe("deleteByName", () => {
		test("deletes the name from its own namespace only, and reports whether it was there", () =>
			withHarness(async ({ context, repos }) => {
				const { namespaceId } = context;
				const otherNamespaceContext = namespaceRequestContextFactory.build();
				await seedActiveAttribute({ namespaceRequestContext: context, repos }, { name: "customer", type: "text" });
				const customerInOtherNamespace = await seedActiveAttribute(
					{ namespaceRequestContext: otherNamespaceContext, repos },
					{ name: "customer", type: "text" }
				);

				expect(await repos.attributeDefinition.deleteByName(namespaceId, "customer")).toBe(true);
				expect(await repos.attributeDefinition.deleteByName(namespaceId, "customer")).toBe(false);

				expect(await repos.attributeDefinition.getByName(namespaceId, "customer")).toBeNull();
				expect(await repos.attributeDefinition.getByName(otherNamespaceContext.namespaceId, "customer")).toEqual(
					customerInOtherNamespace
				);
			}));
	});
});
