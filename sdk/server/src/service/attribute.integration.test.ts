import { createBinaryLatch, settleWithin } from "@aikirun/lib/async";
import { NotFoundError } from "@aikirun/lib/error";
import { ulid } from "ulidx";
import { describe, expect, test } from "vitest";

import { createAttributeService } from "./attribute";
import { createWorkflowRunAttributeService } from "./workflow-run-attribute";
import { AttributeInUseError, AttributeTypeConflictError } from "../errors";
import { withFakeClock } from "../testing/clock";
import { namespaceRequestContextFactory } from "../testing/data-factory/middleware/context";
import { createServiceHarness, withRepos } from "../testing/harness";
import { insertSystemAttributeDefinition } from "../testing/infra/db/attribute-definition";
import { allowsConcurrentWriteTransactions } from "../testing/infra/db/transaction";
import { seedCompletedRun, seedScheduledRun } from "../testing/seed/run";

const withHarness = createServiceHarness();

const ONE_HOUR_MS = 60 * 60 * 1_000;

describe("AttributeService activateAttributes", () => {
	test("adds names that are not on the list, active and with their types", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });

			await attributeService.activateAttributes(context, {
				attributes: [
					{ name: "reviewed", type: "boolean" },
					{ name: "customer", type: "text" },
				],
			});

			expect(await attributeService.listAttributes(context, {})).toEqual({
				attributes: [
					expect.objectContaining({ name: "customer", type: "text", status: "active" }),
					expect.objectContaining({ name: "reviewed", type: "boolean", status: "active" }),
				],
			});
		}));

	test("changes nothing for a name that is already active", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });
			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "text" }] });
			const definition = await repos.attributeDefinition.getByName(context.namespaceId, "customer");

			await withFakeClock(Date.now() + ONE_HOUR_MS, () =>
				attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "text" }] })
			);

			expect(definition).toEqual(expect.objectContaining({ status: "active" }));
			expect(await repos.attributeDefinition.getByName(context.namespaceId, "customer")).toEqual(definition);
		}));

	test("makes an inactive name active again, beside a name it adds", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });
			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "text" }] });
			await attributeService.deactivateAttribute(context, "customer");

			await attributeService.activateAttributes(context, {
				attributes: [
					{ name: "customer", type: "text" },
					{ name: "region", type: "text" },
				],
			});

			expect(await attributeService.listAttributes(context, {})).toEqual({
				attributes: [
					expect.objectContaining({ name: "customer", status: "active" }),
					expect.objectContaining({ name: "region", status: "active" }),
				],
			});
		}));

	test("refuses every name when some exist with another type, and names those", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });
			await attributeService.activateAttributes(context, {
				attributes: [
					{ name: "customer", type: "text" },
					{ name: "region", type: "text" },
					{ name: "reviewed", type: "boolean" },
				],
			});
			await attributeService.deactivateAttribute(context, "region");
			const listed = await attributeService.listAttributes(context, {});

			await expect(
				attributeService.activateAttributes(context, {
					attributes: [
						{ name: "channel", type: "text" },
						{ name: "customer", type: "boolean" },
						{ name: "region", type: "text" },
						{ name: "reviewed", type: "text" },
					],
				})
			).rejects.toMatchObject({
				code: "ATTRIBUTE_TYPE_CONFLICT",
				status: 409,
				conflicts: expect.arrayContaining([
					{ name: "customer", definedType: "text", requestedType: "boolean" },
					{ name: "reviewed", definedType: "boolean", requestedType: "text" },
				]),
			});

			expect(await attributeService.listAttributes(context, {})).toEqual(listed);
		}));

	test("does nothing for an empty group", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });

			await attributeService.activateAttributes(context, { attributes: [] });

			expect(await attributeService.listAttributes(context, {})).toEqual({ attributes: [] });
		}));

	test("adds a name that another namespace and a system attribute have with another type", () =>
		withHarness(async ({ context, db, repos }) => {
			const attributeService = createAttributeService({ repos });
			const otherNamespaceContext = namespaceRequestContextFactory.build();
			await attributeService.activateAttributes(otherNamespaceContext, {
				attributes: [{ name: "customer", type: "boolean" }],
			});
			await insertSystemAttributeDefinition(db, { id: ulid(), name: "customer", type: "boolean" });

			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "text" }] });

			expect(await repos.attributeDefinition.getByName(context.namespaceId, "customer")).toEqual(
				expect.objectContaining({ type: "text", status: "active" })
			);
		}));

	test("fails and adds nothing when a name is deleted before it is read back", () =>
		withHarness(async ({ context, repos }) => {
			await createAttributeService({ repos }).activateAttributes(context, {
				attributes: [{ name: "customer", type: "text" }],
			});
			// The delete runs inside the activation's own transaction, because not every database
			// lets another transaction write while this one is open.
			const attributeService = createAttributeService({
				repos: {
					...repos,
					transaction: (fn) =>
						repos.transaction((txRepos) =>
							fn({
								...txRepos,
								attributeDefinition: {
									...txRepos.attributeDefinition,
									createIfMissing: async (...args) => {
										await txRepos.attributeDefinition.createIfMissing(...args);
										await txRepos.attributeDefinition.deleteByName(context.namespaceId, "customer");
									},
								},
							})
						),
				},
			});

			await expect(
				attributeService.activateAttributes(context, {
					attributes: [
						{ name: "customer", type: "text" },
						{ name: "region", type: "text" },
					],
				})
			).rejects.toThrow("Failed to create attribute customer");

			expect(await repos.attributeDefinition.getByName(context.namespaceId, "region")).toBeNull();
		}));

	for (const { title, secondaryType, expectedSecondaryOutcome, expectedNames } of [
		{
			title: "of the same type, and both succeed",
			secondaryType: "text" as const,
			expectedSecondaryOutcome: { status: "fulfilled", value: undefined },
			expectedNames: ["channel", "customer"],
		},
		{
			title: "of another type, and refuses all of the second one's names",
			secondaryType: "boolean" as const,
			expectedSecondaryOutcome: { status: "rejected", reason: expect.any(AttributeTypeConflictError) },
			expectedNames: ["customer"],
		},
	]) {
		test.skipIf(!allowsConcurrentWriteTransactions())(
			`handles two activations that add the same name at the same moment, the second ${title}`,
			() =>
				withHarness(async ({ context, repos }) =>
					withRepos(async (secondaryRepos) => {
						const primaryAddedName = createBinaryLatch();
						const commitPrimary = createBinaryLatch();
						const secondaryStartedAddingNames = createBinaryLatch();
						const primaryService = createAttributeService({
							repos: {
								...repos,
								transaction: (fn) =>
									repos.transaction(async (txRepos) => {
										const result = await fn(txRepos);
										primaryAddedName.signal();
										await commitPrimary.wait();
										return result;
									}),
							},
						});
						const secondaryService = createAttributeService({
							repos: {
								...secondaryRepos,
								transaction: (fn) =>
									secondaryRepos.transaction((txRepos) =>
										fn({
											...txRepos,
											attributeDefinition: {
												...txRepos.attributeDefinition,
												createIfMissing: (...args) => {
													secondaryStartedAddingNames.signal();
													return txRepos.attributeDefinition.createIfMissing(...args);
												},
											},
										})
									),
							},
						});

						// The first activation adds the name and stays open. It is committed only after
						// the second has started adding its own names.
						const primaryActivation = primaryService.activateAttributes(context, {
							attributes: [{ name: "customer", type: "text" }],
						});
						await primaryAddedName.wait();
						const secondaryActivation = Promise.allSettled([
							secondaryService.activateAttributes(context, {
								attributes: [
									{ name: "channel", type: "text" },
									{ name: "customer", type: secondaryType },
								],
							}),
						]);
						await secondaryStartedAddingNames.wait();
						commitPrimary.signal();

						await primaryActivation;
						expect(await secondaryActivation).toEqual([expectedSecondaryOutcome]);
						expect(
							(await repos.attributeDefinition.list(context.namespaceId, { limit: 10 })).map(({ name }) => name)
						).toEqual(expectedNames);
					})
				)
		);
	}
});

describe("AttributeService deactivateAttribute", () => {
	test("makes an active name inactive", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });
			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "text" }] });

			await attributeService.deactivateAttribute(context, "customer");

			expect(await repos.attributeDefinition.getByName(context.namespaceId, "customer")).toEqual(
				expect.objectContaining({ status: "inactive" })
			);
		}));

	test("changes nothing when the name is already inactive", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });
			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "text" }] });
			await attributeService.deactivateAttribute(context, "customer");
			const definition = await repos.attributeDefinition.getByName(context.namespaceId, "customer");

			await withFakeClock(Date.now() + ONE_HOUR_MS, () => attributeService.deactivateAttribute(context, "customer"));

			expect(definition).toEqual(expect.objectContaining({ status: "inactive" }));
			expect(await repos.attributeDefinition.getByName(context.namespaceId, "customer")).toEqual(definition);
		}));

	test("refuses a name that is not on the list, and names it", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });

			await expect(attributeService.deactivateAttribute(context, "custmer")).rejects.toThrow(
				new NotFoundError("Attribute not found: custmer")
			);
		}));

	test("does not find an attribute whose name breaks the name rule", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });

			await expect(attributeService.deactivateAttribute(context, "cust\0mer")).rejects.toThrow(
				new NotFoundError("Attribute not found: cust\0mer")
			);
		}));

	test("refuses a name that is added just after its first query", () =>
		withHarness(async ({ context, repos }) => {
			const activateCustomer = () =>
				createAttributeService({ repos }).activateAttributes(context, {
					attributes: [{ name: "customer", type: "text" }],
				});
			const attributeService = createAttributeService({
				repos: {
					...repos,
					attributeDefinition: {
						...repos.attributeDefinition,
						getByName: async (...args) => {
							const definition = await repos.attributeDefinition.getByName(...args);
							await activateCustomer();
							return definition;
						},
						deactivateByName: async (...args) => {
							await repos.attributeDefinition.deactivateByName(...args);
							await activateCustomer();
						},
					},
				},
			});

			await expect(attributeService.deactivateAttribute(context, "customer")).rejects.toThrow(
				new NotFoundError("Attribute not found: customer")
			);
		}));
});

describe("AttributeService deleteAttribute", () => {
	test("deletes a name, which can then be activated with another type", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });
			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "boolean" }] });

			await attributeService.deleteAttribute(context, "customer");

			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "text" }] });

			expect(await repos.attributeDefinition.getByName(context.namespaceId, "customer")).toEqual(
				expect.objectContaining({ type: "text", status: "active" })
			);
		}));

	test("refuses a name that is not on the list, and names it", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });

			await expect(attributeService.deleteAttribute(context, "custmer")).rejects.toThrow(
				new NotFoundError("Attribute not found: custmer")
			);
		}));

	test("does not find an attribute whose name breaks the name rule", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });

			await expect(attributeService.deleteAttribute(context, "cust\0mer")).rejects.toThrow(
				new NotFoundError("Attribute not found: cust\0mer")
			);
		}));

	test("refuses to delete an attribute while a completed run has it, and deletes it once no run does", () =>
		withHarness(async ({ context, publisher, repos }) => {
			const attributeService = createAttributeService({ repos });
			const workflowRunAttributeService = createWorkflowRunAttributeService({ repos });
			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "text" }] });
			const { runId } = await seedCompletedRun({ namespaceRequestContext: context, publisher, repos });
			await workflowRunAttributeService.setAttributes(context, {
				id: runId,
				attributes: [{ name: "customer", value: "abc" }],
			});

			await expect(attributeService.deleteAttribute(context, "customer")).rejects.toMatchObject({
				code: "ATTRIBUTE_IN_USE",
				status: 409,
				attributeName: "customer",
			});
			expect(await attributeService.listAttributes(context, {})).toEqual({
				attributes: [expect.objectContaining({ name: "customer", status: "active" })],
			});

			await workflowRunAttributeService.removeAttributes(context, { id: runId, names: ["customer"] });
			await attributeService.deleteAttribute(context, "customer");
			expect(await attributeService.listAttributes(context, {})).toEqual({ attributes: [] });
		}));

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"waits for a request that is setting the attribute on a run, then refuses the delete",
		() =>
			withHarness(async ({ context, repos }) =>
				withRepos(async (secondaryRepos) => {
					await createAttributeService({ repos }).activateAttributes(context, {
						attributes: [{ name: "customer", type: "text" }],
					});
					const { runId } = await seedScheduledRun({ namespaceRequestContext: context, repos });

					const attributeSet = createBinaryLatch();
					const commitSet = createBinaryLatch();
					const workflowRunAttributeService = createWorkflowRunAttributeService({
						repos: {
							...repos,
							transaction: (fn) =>
								repos.transaction(async (txRepos) => {
									const result = await fn(txRepos);
									attributeSet.signal();
									await commitSet.wait();
									return result;
								}),
						},
					});
					const setting = workflowRunAttributeService.setAttributes(context, {
						id: runId,
						attributes: [{ name: "customer", value: "abc" }],
					});
					await attributeSet.wait();

					const deletion = Promise.allSettled([
						createAttributeService({ repos: secondaryRepos }).deleteAttribute(context, "customer"),
					]);
					const deletionSettledBeforeCommit = await settleWithin(deletion, 100);

					commitSet.signal();
					await setting;
					expect(deletionSettledBeforeCommit).toBe(false);
					expect(await deletion).toEqual([{ status: "rejected", reason: expect.any(AttributeInUseError) }]);
				})
			)
	);
});

describe("AttributeService listAttributes", () => {
	test("pages through the names in order, with no next cursor on a last page that is full", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });
			await attributeService.activateAttributes(context, {
				attributes: [
					{ name: "reviewed", type: "boolean" },
					{ name: "customer", type: "text" },
					{ name: "region", type: "text" },
					{ name: "channel", type: "text" },
				],
			});

			expect(await attributeService.listAttributes(context, { limit: 2 })).toEqual({
				attributes: [expect.objectContaining({ name: "channel" }), expect.objectContaining({ name: "customer" })],
				nextCursor: { name: "customer" },
			});
			expect(await attributeService.listAttributes(context, { limit: 2, cursor: { name: "customer" } })).toEqual({
				attributes: [expect.objectContaining({ name: "region" }), expect.objectContaining({ name: "reviewed" })],
			});
		}));

	test("leaves out other namespaces' names and system attributes", () =>
		withHarness(async ({ context, db, repos }) => {
			const attributeService = createAttributeService({ repos });
			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "text" }] });
			await attributeService.activateAttributes(namespaceRequestContextFactory.build(), {
				attributes: [{ name: "region", type: "text" }],
			});
			await insertSystemAttributeDefinition(db, { id: ulid(), name: "channel", type: "text" });

			expect(await attributeService.listAttributes(context, {})).toEqual({
				attributes: [expect.objectContaining({ name: "customer" })],
			});
		}));
});
