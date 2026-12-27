import { createBinaryLatch, settleWithin } from "@aikirun/lib/async";
import { NotFoundError } from "@aikirun/lib/error";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import { describe, expect, test } from "vitest";

import { createAttributeService } from "./attribute";
import { createWorkflowRunAttributeService } from "./workflow-run-attribute";
import { AttributeInUseError, AttributeTypeConflictError } from "../errors";
import { withFakeClock } from "../testing/clock";
import { namespaceRequestContextFactory } from "../testing/data-factory/middleware/context";
import { createServiceHarness, withRepos } from "../testing/harness";
import { setAttributeDefinitionsCreatedAt } from "../testing/infra/db/attribute-definition";
import { allowsConcurrentWriteTransactions, holdTransactionsOpen } from "../testing/infra/db/transaction";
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
					{ name: "customer", type: "string" },
				],
			});

			expect(await attributeService.listAttributes(context, {})).toEqual({
				attributes: [
					expect.objectContaining({ name: "customer", type: "string", status: "active" }),
					expect.objectContaining({ name: "reviewed", type: "boolean", status: "active" }),
				],
			});
		}));

	test("changes nothing for a name that is already active", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });
			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "string" }] });
			const definition = await repos.attributeDefinition.getByName(context.namespaceId, "customer");

			await withFakeClock(Date.now() + ONE_HOUR_MS, () =>
				attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "string" }] })
			);

			expect(definition).toEqual(expect.objectContaining({ status: "active" }));
			expect(await repos.attributeDefinition.getByName(context.namespaceId, "customer")).toEqual(definition);
		}));

	test("makes an inactive name active again, beside a name it adds", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });
			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "string" }] });
			await attributeService.deactivateAttribute(context, "customer");

			await attributeService.activateAttributes(context, {
				attributes: [
					{ name: "customer", type: "string" },
					{ name: "region", type: "string" },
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
					{ name: "customer", type: "string" },
					{ name: "region", type: "string" },
					{ name: "reviewed", type: "boolean" },
				],
			});
			await attributeService.deactivateAttribute(context, "region");
			const listed = await attributeService.listAttributes(context, {});

			await expect(
				attributeService.activateAttributes(context, {
					attributes: [
						{ name: "channel", type: "string" },
						{ name: "customer", type: "boolean" },
						{ name: "region", type: "string" },
						{ name: "reviewed", type: "string" },
					],
				})
			).rejects.toMatchObject({
				code: "ATTRIBUTE_TYPE_CONFLICT",
				status: 409,
				conflicts: expect.arrayContaining([
					{ name: "customer", definedType: "string", requestedType: "boolean" },
					{ name: "reviewed", definedType: "boolean", requestedType: "string" },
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

	test("adds a name that another namespace has with another type", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });
			const otherNamespaceContext = namespaceRequestContextFactory.build();
			await attributeService.activateAttributes(otherNamespaceContext, {
				attributes: [{ name: "customer", type: "boolean" }],
			});

			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "string" }] });

			expect(await repos.attributeDefinition.getByName(context.namespaceId, "customer")).toEqual(
				expect.objectContaining({ type: "string", status: "active" })
			);
		}));

	test("refuses every name when the new ones of a type would exceed its limit, and lists all the new ones of that type", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });
			await attributeService.activateAttributes(context, {
				attributes: Array.from({ length: 9 }, (_, index) => ({ name: `label-${index}`, type: "string" as const })),
			});
			await attributeService.deactivateAttribute(context, "label-8");
			const listed = await attributeService.listAttributes(context, {});

			await expect(
				attributeService.activateAttributes(context, {
					attributes: [
						{ name: "customer", type: "string" },
						{ name: "label-0", type: "string" },
						{ name: "label-8", type: "string" },
						{ name: "region", type: "string" },
						{ name: "reviewed", type: "boolean" },
					],
				})
			).rejects.toMatchObject({
				code: "ATTRIBUTE_LIMIT_EXCEEDED",
				status: 409,
				message:
					'Cannot activate "customer", "region": a namespace can have at most 10 string attributes, including inactive ones, and this one has room for 1 more.',
				excesses: [{ type: "string", names: ["customer", "region"], remainingCount: 1, maxCount: 10 }],
			});

			expect(await attributeService.listAttributes(context, {})).toEqual(listed);
		}));

	test("activates all 13 names again when the namespace is full", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });
			const attributes = [
				...Array.from({ length: 3 }, (_, index) => ({ name: `flag-${index}`, type: "boolean" as const })),
				...Array.from({ length: 10 }, (_, index) => ({ name: `label-${index}`, type: "string" as const })),
			];
			await attributeService.activateAttributes(context, { attributes });
			await attributeService.deactivateAttribute(context, "label-4");

			await attributeService.activateAttributes(context, { attributes });

			expect(await attributeService.listAttributes(context, {})).toEqual({
				attributes: attributes.map((attribute) => expect.objectContaining({ ...attribute, status: "active" })),
			});
		}));

	test("keeps the time a name was first activated when it is activated again", () =>
		withHarness(async ({ context, db, repos }) => {
			const attributeService = createAttributeService({ repos });
			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "string" }] });
			await attributeService.deactivateAttribute(context, "customer");
			await setAttributeDefinitionsCreatedAt(db, 1 as TimestampMs);

			await attributeService.activateAttributes(context, {
				attributes: [
					{ name: "customer", type: "string" },
					{ name: "region", type: "string" },
				],
			});

			const region = await repos.attributeDefinition.getByName(context.namespaceId, "region");
			expect(region?.createdAt).toBeGreaterThan(1);
			expect(await attributeService.listAttributes(context, {})).toEqual({
				attributes: [
					{ name: "customer", type: "string", status: "active", createdAt: 1, updatedAt: region?.createdAt },
					{
						name: "region",
						type: "string",
						status: "active",
						createdAt: region?.createdAt,
						updatedAt: region?.createdAt,
					},
				],
			});
		}));

	for (const { title, secondaryType, expectedSecondaryOutcome, expectedNames } of [
		{
			title: "of the same type, and both succeed",
			secondaryType: "string" as const,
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
						const primary = holdTransactionsOpen(repos);
						const secondaryStartedAddingNames = createBinaryLatch();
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
						const primaryActivation = createAttributeService({ repos: primary.repos }).activateAttributes(context, {
							attributes: [{ name: "customer", type: "string" }],
						});
						await primary.workDone.wait();
						const secondaryActivation = Promise.allSettled([
							secondaryService.activateAttributes(context, {
								attributes: [
									{ name: "channel", type: "string" },
									{ name: "customer", type: secondaryType },
								],
							}),
						]);
						await secondaryStartedAddingNames.wait();
						primary.commit.signal();

						await primaryActivation;
						expect(await secondaryActivation).toEqual([expectedSecondaryOutcome]);
						expect(
							(await repos.attributeDefinition.listNamed(context.namespaceId, { limit: 10 })).map(({ name }) => name)
						).toEqual(expectedNames);
					})
				)
		);
	}

	for (const { title, existingAttributes } of [
		{ title: "a new namespace", existingAttributes: [] },
		{ title: "a namespace that has attributes", existingAttributes: [{ name: "channel", type: "string" as const }] },
	]) {
		test.skipIf(!allowsConcurrentWriteTransactions())(
			`keeps the names of both of two activations at the same moment in ${title}`,
			() =>
				withHarness(async ({ context, repos }) =>
					withRepos(async (secondaryRepos) => {
						const attributeService = createAttributeService({ repos });
						await attributeService.activateAttributes(context, { attributes: existingAttributes });

						const primaryChoseColumns = createBinaryLatch();
						const primaryMayWrite = createBinaryLatch();
						const primaryService = createAttributeService({
							repos: {
								...repos,
								transaction: (fn) =>
									repos.transaction((txRepos) =>
										fn({
											...txRepos,
											attributeDefinition: {
												...txRepos.attributeDefinition,
												activate: async (...args) => {
													primaryChoseColumns.signal();
													await primaryMayWrite.wait();
													await txRepos.attributeDefinition.activate(...args);
												},
											},
										})
									),
							},
						});
						const primaryActivation = primaryService.activateAttributes(context, {
							attributes: [
								{ name: "customer", type: "string" },
								{ name: "reviewed", type: "boolean" },
							],
						});
						await primaryChoseColumns.wait();
						const secondaryActivation = createAttributeService({ repos: secondaryRepos }).activateAttributes(context, {
							attributes: [
								{ name: "approved", type: "boolean" },
								{ name: "region", type: "string" },
							],
						});
						const settledBeforePrimary = await settleWithin(secondaryActivation, 100);

						primaryMayWrite.signal();
						await primaryActivation;
						await secondaryActivation;
						expect(settledBeforePrimary).toBe(false);
						const { attributes } = await attributeService.listAttributes(context, {});
						expect(attributes.map(({ name, type }) => ({ name, type }))).toEqual([
							{ name: "approved", type: "boolean" },
							...existingAttributes,
							{ name: "customer", type: "string" },
							{ name: "region", type: "string" },
							{ name: "reviewed", type: "boolean" },
						]);
					})
				)
		);
	}

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"adds an inactive name again when a delete of it has already started",
		() =>
			withHarness(async ({ context, repos }) =>
				withRepos(async (secondaryRepos) => {
					const attributeService = createAttributeService({ repos });
					await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "string" }] });
					await attributeService.deactivateAttribute(context, "customer");

					const held = holdTransactionsOpen(repos);
					const deletion = createAttributeService({ repos: held.repos }).deleteAttribute(context, "customer");
					await held.workDone.wait();
					const activation = createAttributeService({ repos: secondaryRepos }).activateAttributes(context, {
						attributes: [{ name: "customer", type: "string" }],
					});
					const settledBeforeCommit = await settleWithin(activation, 100);

					held.commit.signal();
					await deletion;
					await activation;
					expect(settledBeforeCommit).toBe(false);
					expect(await attributeService.listAttributes(context, {})).toEqual({
						attributes: [expect.objectContaining({ name: "customer", type: "string", status: "active" })],
					});
				})
			)
	);
});

describe("AttributeService deactivateAttribute", () => {
	test("makes an active name inactive", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });
			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "string" }] });

			await attributeService.deactivateAttribute(context, "customer");

			expect(await repos.attributeDefinition.getByName(context.namespaceId, "customer")).toEqual(
				expect.objectContaining({ status: "inactive" })
			);
		}));

	test("changes nothing when the name is already inactive", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });
			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "string" }] });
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
					attributes: [{ name: "customer", type: "string" }],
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

			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "string" }] });

			expect(await repos.attributeDefinition.getByName(context.namespaceId, "customer")).toEqual(
				expect.objectContaining({ type: "string", status: "active" })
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
			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "string" }] });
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
						attributes: [{ name: "customer", type: "string" }],
					});
					const { runId } = await seedScheduledRun({ namespaceRequestContext: context, repos });

					const held = holdTransactionsOpen(repos);
					const setting = createWorkflowRunAttributeService({ repos: held.repos }).setAttributes(context, {
						id: runId,
						attributes: [{ name: "customer", value: "abc" }],
					});
					await held.workDone.wait();

					const deletion = Promise.allSettled([
						createAttributeService({ repos: secondaryRepos }).deleteAttribute(context, "customer"),
					]);
					const deletionSettledBeforeCommit = await settleWithin(deletion, 100);

					held.commit.signal();
					await setting;
					expect(deletionSettledBeforeCommit).toBe(false);
					expect(await deletion).toEqual([{ status: "rejected", reason: expect.any(AttributeInUseError) }]);
				})
			)
	);

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"waits for a request that is removing the attribute from its last run, then deletes it",
		() =>
			withHarness(async ({ context, repos }) =>
				withRepos(async (secondaryRepos) => {
					const attributeService = createAttributeService({ repos });
					await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "string" }] });
					const { runId } = await seedScheduledRun({ namespaceRequestContext: context, repos });
					await createWorkflowRunAttributeService({ repos }).setAttributes(context, {
						id: runId,
						attributes: [{ name: "customer", value: "abc" }],
					});

					const held = holdTransactionsOpen(repos);
					const removal = createWorkflowRunAttributeService({ repos: held.repos }).removeAttributes(context, {
						id: runId,
						names: ["customer"],
					});
					await held.workDone.wait();
					const deletion = Promise.allSettled([
						createAttributeService({ repos: secondaryRepos }).deleteAttribute(context, "customer"),
					]);
					const settledBeforeCommit = await settleWithin(deletion, 100);

					held.commit.signal();
					await removal;
					expect(settledBeforeCommit).toBe(false);
					expect(await deletion).toEqual([{ status: "fulfilled", value: undefined }]);
					expect(await attributeService.listAttributes(context, {})).toEqual({ attributes: [] });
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
					{ name: "customer", type: "string" },
					{ name: "region", type: "string" },
					{ name: "channel", type: "string" },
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

	test("leaves out other namespaces' names", () =>
		withHarness(async ({ context, repos }) => {
			const attributeService = createAttributeService({ repos });
			await attributeService.activateAttributes(context, { attributes: [{ name: "customer", type: "string" }] });
			await attributeService.activateAttributes(namespaceRequestContextFactory.build(), {
				attributes: [{ name: "region", type: "string" }],
			});

			expect(await attributeService.listAttributes(context, {})).toEqual({
				attributes: [expect.objectContaining({ name: "customer" })],
			});
		}));
});
