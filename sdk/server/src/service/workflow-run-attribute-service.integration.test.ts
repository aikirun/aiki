import { settleWithin } from "@aikirun/lib/async";
import { NotFoundError } from "@aikirun/lib/error";
import type { AttributeEntry } from "@aikirun/types/attribute";
import { describe, expect, test } from "vitest";

import { createAttributeService } from "./attribute-service";
import { createWorkflowRunAttributeService, type WorkflowRunAttributeService } from "./workflow-run-attribute-service";
import type { NamespaceRequestContext } from "../middleware/context";
import { namespaceRequestContextFactory } from "../testing/data-factory/middleware/context";
import { createServiceHarness, withRepos } from "../testing/harness";
import { allowsConcurrentWriteTransactions, holdTransactionsOpen } from "../testing/infra/db/transaction";
import { seedActiveAttribute, seedInactiveAttribute } from "../testing/seed/attribute";
import { seedCompletedRun, seedScheduledRun } from "../testing/seed/run";

const withHarness = createServiceHarness();

describe("WorkflowRunAttributeService setAttributes", () => {
	test("replaces a value the run has and leaves its other attributes alone, without moving the run's revision", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			await seedActiveAttribute(deps, { name: "customer", type: "string" });
			await seedActiveAttribute(deps, { name: "reviewed", type: "boolean" });
			const { runId, revisionWhenScheduled } = await seedScheduledRun(deps);
			const service = createWorkflowRunAttributeService({ repos });
			await service.setAttributes(context, {
				id: runId,
				attributes: [
					{ name: "customer", value: "abc" },
					{ name: "reviewed", value: false },
				],
			});

			await service.setAttributes(context, { id: runId, attributes: [{ name: "reviewed", value: true }] });

			expect(await service.getAttributes(context, runId)).toEqual([
				{ name: "customer", type: "string", value: "abc" },
				{ name: "reviewed", type: "boolean", value: true },
			]);
			expect(await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId })).toEqual(
				expect.objectContaining({ revision: revisionWhenScheduled })
			);
		}));

	test("sets attributes on a run that has completed", () =>
		withHarness(async ({ context, publisher, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			await seedActiveAttribute(deps, { name: "reviewed", type: "boolean" });
			const { runId } = await seedCompletedRun({ ...deps, publisher });
			const service = createWorkflowRunAttributeService({ repos });

			await service.setAttributes(context, { id: runId, attributes: [{ name: "reviewed", value: true }] });

			expect(await service.getAttributes(context, runId)).toEqual([{ name: "reviewed", type: "boolean", value: true }]);
		}));

	test("sets none of the attributes when some are rejected, and says why each one was", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			await seedActiveAttribute(deps, { name: "customer", type: "string" });
			await seedActiveAttribute(deps, { name: "reviewed", type: "boolean" });
			await seedInactiveAttribute(deps, { name: "region", type: "string" });
			await seedActiveAttribute({ repos }, { name: "channel", type: "string" });
			const { runId } = await seedScheduledRun(deps);
			const service = createWorkflowRunAttributeService({ repos });

			await expect(
				service.setAttributes(context, {
					id: runId,
					attributes: [
						{ name: "customer", value: "abc" },
						{ name: "channel", value: "web" },
						{ name: "region", value: "eu" },
						{ name: "reviewed", value: "yes" },
					],
				})
			).rejects.toMatchObject({
				code: "ATTRIBUTES_REJECTED",
				status: 400,
				message:
					"Attributes were rejected: channel does not exist; region is inactive; reviewed is boolean, but its value is string",
			});

			expect(await service.getAttributes(context, runId)).toEqual([]);
		}));

	test("rejects a value that is neither string nor boolean, and one that is missing", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			for (const name of ["channel", "customer", "label", "region"]) {
				await seedActiveAttribute(deps, { name, type: "string" });
			}
			const { runId } = await seedScheduledRun(deps);
			const service = createWorkflowRunAttributeService({ repos });

			await expect(
				service.setAttributes(context, {
					id: runId,
					attributes: [
						{ name: "channel", value: null },
						{ name: "customer", value: 5 },
						{ name: "label", value: { id: "abc" } },
						{ name: "region" },
					],
				})
			).rejects.toMatchObject({
				code: "ATTRIBUTES_REJECTED",
				message:
					"Attributes were rejected: channel is string, but its value is null; customer is string, but its value is number; label is string, but its value is object; region is string, but its value is undefined",
			});
		}));

	test("rejects an attribute whose name breaks the name rule as one that does not exist", () =>
		withHarness(async ({ context, repos }) => {
			const { runId } = await seedScheduledRun({ namespaceRequestContext: context, repos });
			const service = createWorkflowRunAttributeService({ repos });

			await expect(
				service.setAttributes(context, { id: runId, attributes: [{ name: "cust\0mer", value: "abc" }] })
			).rejects.toMatchObject({
				code: "ATTRIBUTES_REJECTED",
				message: "Attributes were rejected: cust\0mer does not exist",
			});
		}));

	test("accepts a request with 13 attributes, one of them a string of 256 characters", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			const attributes: AttributeEntry[] = [{ name: "customer", value: "a".repeat(256) }];
			await seedActiveAttribute(deps, { name: "customer", type: "string" });
			for (let index = 0; index < 3; index++) {
				await seedActiveAttribute(deps, { name: `flag-${index}`, type: "boolean" });
				attributes.push({ name: `flag-${index}`, value: true });
			}
			for (let index = 0; index < 9; index++) {
				await seedActiveAttribute(deps, { name: `label-${index}`, type: "string" });
				attributes.push({ name: `label-${index}`, value: `value-${index}` });
			}
			const { runId } = await seedScheduledRun(deps);
			const service = createWorkflowRunAttributeService({ repos });

			await service.setAttributes(context, { id: runId, attributes });

			expect((await service.getAttributes(context, runId)).map(({ name, value }) => ({ name, value }))).toEqual(
				attributes
			);
		}));

	test("rejects a request with 14 attributes", () =>
		withHarness(async ({ context, repos }) => {
			const { runId } = await seedScheduledRun({ namespaceRequestContext: context, repos });
			const service = createWorkflowRunAttributeService({ repos });

			await expect(
				service.setAttributes(context, {
					id: runId,
					attributes: Array.from({ length: 14 }, (_, index) => ({ name: `label-${index}`, value: true })),
				})
			).rejects.toMatchObject({
				code: "ATTRIBUTES_REJECTED",
				message: "Attributes were rejected: 14 were given, the maximum is 13",
			});
		}));

	test("rejects a string that is too long or contains NUL, and an attribute given twice even with the same value", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			for (const name of ["channel", "customer", "region"]) {
				await seedActiveAttribute(deps, { name, type: "string" });
			}
			const { runId } = await seedScheduledRun(deps);
			const service = createWorkflowRunAttributeService({ repos });

			await expect(
				service.setAttributes(context, {
					id: runId,
					attributes: [
						{ name: "channel", value: "a".repeat(257) },
						{ name: "customer", value: "a\0b" },
						{ name: "region", value: "eu" },
						{ name: "region", value: "eu" },
					],
				})
			).rejects.toMatchObject({
				code: "ATTRIBUTES_REJECTED",
				message:
					"Attributes were rejected: channel is 257 characters long, the maximum is 256; customer contains a NUL character; region is given more than once",
			});

			expect(await service.getAttributes(context, runId)).toEqual([]);
		}));

	test("does not show a deleted attribute's value under a name activated later", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			const attributeService = createAttributeService({ repos });
			const customer = await seedActiveAttribute(deps, { name: "customer", type: "string" });
			await seedActiveAttribute(deps, { name: "reviewed", type: "boolean" });
			const { runId } = await seedScheduledRun(deps);
			const service = createWorkflowRunAttributeService({ repos });
			await service.setAttributes(context, {
				id: runId,
				attributes: [
					{ name: "customer", value: "abc" },
					{ name: "reviewed", value: true },
				],
			});
			await service.removeAttributes(context, { id: runId, names: ["customer"] });
			await attributeService.deleteAttribute(context, "customer");

			const region = await seedActiveAttribute(deps, { name: "region", type: "string" });

			expect(region.columnNumber).toBe(customer.columnNumber);
			expect(await service.getAttributes(context, runId)).toEqual([{ name: "reviewed", type: "boolean", value: true }]);
		}));

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"keeps the attributes of both of two requests at the same moment that set different ones on a run",
		() =>
			withHarness(async ({ context, repos }) =>
				withRepos(async (secondaryRepos) => {
					const deps = { namespaceRequestContext: context, repos };
					await seedActiveAttribute(deps, { name: "customer", type: "string" });
					await seedActiveAttribute(deps, { name: "region", type: "string" });
					const { runId } = await seedScheduledRun(deps);

					const held = holdTransactionsOpen(repos);
					const settingCustomer = createWorkflowRunAttributeService({ repos: held.repos }).setAttributes(context, {
						id: runId,
						attributes: [{ name: "customer", value: "abc" }],
					});
					await held.workDone.wait();
					const settingRegion = createWorkflowRunAttributeService({ repos: secondaryRepos }).setAttributes(context, {
						id: runId,
						attributes: [{ name: "region", value: "eu" }],
					});
					await settleWithin(settingRegion, 100);

					held.commit.signal();
					await settingCustomer;
					await settingRegion;
					expect(await createWorkflowRunAttributeService({ repos }).getAttributes(context, runId)).toEqual([
						{ name: "customer", type: "string", value: "abc" },
						{ name: "region", type: "string", value: "eu" },
					]);
				})
			)
	);

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"waits for a run that is ending, so that the run is found by the attribute and its final status",
		() =>
			withHarness(async ({ context, repos }) =>
				withRepos(async (secondaryRepos) => {
					const { namespaceId } = context;
					const deps = { namespaceRequestContext: context, repos };
					const { id: definitionId, columnNumber } = await seedActiveAttribute(deps, {
						name: "customer",
						type: "string",
					});
					const { runId } = await seedScheduledRun(deps);

					const held = holdTransactionsOpen(repos);
					const cancellation = held.repos.transaction((txRepos) =>
						txRepos.workflowRun.bulkTransitionToCancelledInNamespace(namespaceId, [runId])
					);
					await held.workDone.wait();
					const setting = createWorkflowRunAttributeService({ repos: secondaryRepos }).setAttributes(context, {
						id: runId,
						attributes: [{ name: "customer", value: "abc" }],
					});
					const settledBeforeCommit = await settleWithin(setting, 100);

					held.commit.signal();
					await cancellation;
					await setting;
					expect(settledBeforeCommit).toBe(false);
					expect(
						await repos.workflowRun.listByAttribute(
							{
								namespaceId,
								attribute: { definitionId, name: "customer", type: "string", columnNumber, value: "abc" },
								status: "cancelled",
							},
							{ limit: 10 },
							{ order: "asc" }
						)
					).toEqual([expect.objectContaining({ id: runId })]);
				})
			)
	);

	test.skipIf(!allowsConcurrentWriteTransactions())("does not wait for an activation of other attributes", () =>
		withHarness(async ({ context, repos }) =>
			withRepos(async (secondaryRepos) => {
				const deps = { namespaceRequestContext: context, repos };
				await seedActiveAttribute(deps, { name: "customer", type: "string" });
				const { runId } = await seedScheduledRun(deps);

				const held = holdTransactionsOpen(repos);
				const activation = createAttributeService({ repos: held.repos }).activateAttributes(context, {
					attributes: [{ name: "region", type: "string" }],
				});
				await held.workDone.wait();
				const setting = createWorkflowRunAttributeService({ repos: secondaryRepos }).setAttributes(context, {
					id: runId,
					attributes: [{ name: "customer", value: "abc" }],
				});
				const settledBeforeCommit = await settleWithin(setting, 2_000);

				held.commit.signal();
				await activation;
				await setting;
				expect(settledBeforeCommit).toBe(true);
			})
		)
	);

	// In name order, the request would hold the row of "approved" while it waits for
	// "customer". The activation wants that row and the row of "region", so each would wait
	// for the other.
	test.skipIf(!allowsConcurrentWriteTransactions())("does not deadlock with an activation at the same moment", () =>
		withHarness(async ({ context, repos }) =>
			withRepos(async (regionDeleteRepos) =>
				withRepos(async (customerLockRepos) =>
					withRepos(async (settingRepos) => {
						const deps = { namespaceRequestContext: context, repos };
						const { runId } = await seedScheduledRun(deps);
						// "label" takes string column 1, which every activation locks first.
						await seedActiveAttribute(deps, { name: "label", type: "string" });
						await seedActiveAttribute(deps, { name: "region", type: "string" });
						await seedActiveAttribute(deps, { name: "customer", type: "string" });
						await seedInactiveAttribute(deps, { name: "approved", type: "boolean" });

						const regionDelete = holdTransactionsOpen(regionDeleteRepos);
						const deletingRegion = createAttributeService({ repos: regionDelete.repos }).deleteAttribute(
							context,
							"region"
						);
						await regionDelete.workDone.wait();
						const customerLock = holdTransactionsOpen(customerLockRepos);
						const lockingCustomer = customerLock.repos.transaction((txRepos) =>
							txRepos.attributeDefinition.getByName(context.namespaceId, "customer", { lock: "update" })
						);
						await customerLock.workDone.wait();

						const setting = Promise.allSettled([
							createWorkflowRunAttributeService({ repos: settingRepos }).setAttributes(context, {
								id: runId,
								attributes: [
									{ name: "approved", value: true },
									{ name: "customer", value: "abc" },
									{ name: "region", value: "eu" },
								],
							}),
						]);
						await settleWithin(setting, 100);
						regionDelete.commit.signal();
						await deletingRegion;
						await settleWithin(setting, 100);
						const activation = Promise.allSettled([
							createAttributeService({ repos }).activateAttributes(context, {
								attributes: [
									{ name: "approved", type: "boolean" },
									{ name: "channel", type: "string" },
								],
							}),
						]);
						await settleWithin(activation, 100);
						customerLock.commit.signal();
						await lockingCustomer;

						expect(await setting).toEqual([
							{
								status: "rejected",
								reason: expect.objectContaining({ code: "ATTRIBUTES_REJECTED" }),
							},
						]);
						expect(await activation).toEqual([{ status: "fulfilled", value: undefined }]);
					})
				)
			)
		)
	);

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"waits for a delete of the attribute that has already started, then rejects the attribute",
		() =>
			withHarness(async ({ context, repos }) =>
				withRepos(async (secondaryRepos) => {
					const deps = { namespaceRequestContext: context, repos };
					await seedActiveAttribute(deps, { name: "customer", type: "string" });
					const { runId } = await seedScheduledRun(deps);

					const held = holdTransactionsOpen(repos);
					const deletion = createAttributeService({ repos: held.repos }).deleteAttribute(context, "customer");
					await held.workDone.wait();

					const setting = createWorkflowRunAttributeService({ repos: secondaryRepos }).setAttributes(context, {
						id: runId,
						attributes: [{ name: "customer", value: "abc" }],
					});
					const settingOutcome = Promise.allSettled([setting]);
					const settledBeforeCommit = await settleWithin(settingOutcome, 100);

					held.commit.signal();
					await deletion;
					expect(settledBeforeCommit).toBe(false);
					expect(await settingOutcome).toEqual([
						{
							status: "rejected",
							reason: expect.objectContaining({
								code: "ATTRIBUTES_REJECTED",
								message: "Attributes were rejected: customer does not exist",
							}),
						},
					]);
				})
			)
	);
});

describe("WorkflowRunAttributeService removeAttributes", () => {
	test("removes the given attributes, inactive ones included, and ignores one the run does not have", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			await seedActiveAttribute(deps, { name: "channel", type: "string" });
			await seedActiveAttribute(deps, { name: "customer", type: "string" });
			await seedActiveAttribute(deps, { name: "region", type: "string" });
			const { runId } = await seedScheduledRun(deps);
			const service = createWorkflowRunAttributeService({ repos });
			await service.setAttributes(context, {
				id: runId,
				attributes: [
					{ name: "customer", value: "abc" },
					{ name: "region", value: "eu" },
				],
			});
			await createAttributeService({ repos }).deactivateAttribute(context, "customer");

			await service.removeAttributes(context, { id: runId, names: ["channel", "customer"] });

			expect(await service.getAttributes(context, runId)).toEqual([{ name: "region", type: "string", value: "eu" }]);
		}));

	test("removes nothing when an attribute does not exist, and says which one", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			await seedActiveAttribute(deps, { name: "customer", type: "string" });
			const { runId } = await seedScheduledRun(deps);
			const service = createWorkflowRunAttributeService({ repos });
			await service.setAttributes(context, { id: runId, attributes: [{ name: "customer", value: "abc" }] });

			await expect(
				service.removeAttributes(context, { id: runId, names: ["customer", "custmer"] })
			).rejects.toMatchObject({
				code: "NOT_FOUND",
				message: "Attributes not found: custmer",
			});

			expect(await service.getAttributes(context, runId)).toEqual([{ name: "customer", type: "string", value: "abc" }]);
		}));

	test("does not find an attribute whose name breaks the name rule", () =>
		withHarness(async ({ context, repos }) => {
			const { runId } = await seedScheduledRun({ namespaceRequestContext: context, repos });
			const service = createWorkflowRunAttributeService({ repos });

			await expect(service.removeAttributes(context, { id: runId, names: ["cust\0mer"] })).rejects.toThrow(
				new NotFoundError("Attributes not found: cust\0mer")
			);
		}));

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"waits for a delete of the attribute that has already started, then says it does not exist",
		() =>
			withHarness(async ({ context, repos }) =>
				withRepos(async (secondaryRepos) => {
					const deps = { namespaceRequestContext: context, repos };
					await seedActiveAttribute(deps, { name: "customer", type: "string" });
					const { runId } = await seedScheduledRun(deps);

					const held = holdTransactionsOpen(repos);
					const deletion = createAttributeService({ repos: held.repos }).deleteAttribute(context, "customer");
					await held.workDone.wait();
					const removal = Promise.allSettled([
						createWorkflowRunAttributeService({ repos: secondaryRepos }).removeAttributes(context, {
							id: runId,
							names: ["customer"],
						}),
					]);
					const settledBeforeCommit = await settleWithin(removal, 100);

					held.commit.signal();
					await deletion;
					expect(settledBeforeCommit).toBe(false);
					expect(await removal).toEqual([
						{ status: "rejected", reason: new NotFoundError("Attributes not found: customer") },
					]);
				})
			)
	);
});

describe("WorkflowRunAttributeService run lookup", () => {
	for (const [name, callService] of Object.entries({
		setAttributes: (service, context, id) =>
			service.setAttributes(context, { id, attributes: [{ name: "customer", value: "abc" }] }),
		removeAttributes: (service, context, id) => service.removeAttributes(context, { id, names: ["customer"] }),
		getAttributes: (service, context, id) => service.getAttributes(context, id),
	} satisfies {
		[Method in keyof WorkflowRunAttributeService]: (
			service: WorkflowRunAttributeService,
			context: NamespaceRequestContext,
			id: string
		) => Promise<unknown>;
	})) {
		test(`${name} does not find a run of another namespace`, () =>
			withHarness(async ({ context, repos }) => {
				const otherNamespaceContext = namespaceRequestContextFactory.build();
				await seedActiveAttribute({ namespaceRequestContext: context, repos }, { name: "customer", type: "string" });
				const { runId } = await seedScheduledRun({ namespaceRequestContext: otherNamespaceContext, repos });
				const service = createWorkflowRunAttributeService({ repos });

				await expect(callService(service, context, runId)).rejects.toThrow(
					new NotFoundError(`Workflow run not found: ${runId}`)
				);
			}));
	}

	test("setAttributes does not find a run of another namespace, even when it is given no attributes", () =>
		withHarness(async ({ context, repos }) => {
			const otherNamespaceContext = namespaceRequestContextFactory.build();
			const { runId } = await seedScheduledRun({ namespaceRequestContext: otherNamespaceContext, repos });
			const service = createWorkflowRunAttributeService({ repos });

			await expect(service.setAttributes(context, { id: runId, attributes: [] })).rejects.toThrow(
				new NotFoundError(`Workflow run not found: ${runId}`)
			);
		}));
});
