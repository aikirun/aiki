import { createBinaryLatch, settleWithin } from "@aikirun/lib/async";
import { NotFoundError } from "@aikirun/lib/error";
import type { AttributeEntry } from "@aikirun/types/attribute";
import { describe, expect, test } from "vitest";

import { createAttributeService } from "./attribute";
import { createWorkflowRunAttributeService, type WorkflowRunAttributeService } from "./workflow-run-attribute";
import type { NamespaceRequestContext } from "../middleware/context";
import { namespaceRequestContextFactory } from "../testing/data-factory/middleware/context";
import { createServiceHarness, withRepos } from "../testing/harness";
import { allowsConcurrentWriteTransactions } from "../testing/infra/db/transaction";
import { seedActiveAttribute, seedInactiveAttribute } from "../testing/seed/attribute";
import { seedCompletedRun, seedScheduledRun } from "../testing/seed/run";

const withHarness = createServiceHarness();

describe("WorkflowRunAttributeService setAttributes", () => {
	test("replaces a value the run has and leaves its other attributes alone, without moving the run's revision", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			await seedActiveAttribute(deps, { name: "customer", type: "text" });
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
				{ name: "customer", type: "text", value: "abc" },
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
			await seedActiveAttribute(deps, { name: "customer", type: "text" });
			await seedActiveAttribute(deps, { name: "reviewed", type: "boolean" });
			await seedInactiveAttribute(deps, { name: "region", type: "text" });
			await seedActiveAttribute({ repos }, { name: "channel", type: "text" });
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
					"Attributes were rejected: channel does not exist; region is inactive; reviewed is boolean, but its value is text",
			});

			expect(await service.getAttributes(context, runId)).toEqual([]);
		}));

	test("rejects a value that is neither text nor boolean, and one that is missing", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			for (const name of ["channel", "customer", "label", "region"]) {
				await seedActiveAttribute(deps, { name, type: "text" });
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
					"Attributes were rejected: channel is text, but its value is null; customer is text, but its value is number; label is text, but its value is object; region is text, but its value is undefined",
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

	test("accepts a request with 10 attributes, one of them a text of 256 characters", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			const attributes: AttributeEntry[] = [{ name: "customer", value: "a".repeat(256) }];
			await seedActiveAttribute(deps, { name: "customer", type: "text" });
			for (let index = 0; index < 9; index++) {
				await seedActiveAttribute(deps, { name: `label-${index}`, type: "boolean" });
				attributes.push({ name: `label-${index}`, value: true });
			}
			const { runId } = await seedScheduledRun(deps);
			const service = createWorkflowRunAttributeService({ repos });

			await service.setAttributes(context, { id: runId, attributes });

			expect((await service.getAttributes(context, runId)).map(({ name, value }) => ({ name, value }))).toEqual(
				attributes
			);
		}));

	test("rejects a request with 11 attributes", () =>
		withHarness(async ({ context, repos }) => {
			const { runId } = await seedScheduledRun({ namespaceRequestContext: context, repos });
			const service = createWorkflowRunAttributeService({ repos });

			await expect(
				service.setAttributes(context, {
					id: runId,
					attributes: Array.from({ length: 11 }, (_, index) => ({ name: `label-${index}`, value: true })),
				})
			).rejects.toMatchObject({
				code: "ATTRIBUTES_REJECTED",
				message: "Attributes were rejected: 11 were given, the maximum is 10",
			});
		}));

	test("rejects a text that is too long or contains NUL, and an attribute given twice even with the same value", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			for (const name of ["channel", "customer", "region"]) {
				await seedActiveAttribute(deps, { name, type: "text" });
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

	test("changes nothing when a request would take the run past 10 attributes", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			for (let index = 0; index < 11; index++) {
				await seedActiveAttribute(deps, { name: `label-${index}`, type: "boolean" });
			}
			const { runId } = await seedScheduledRun(deps);
			const service = createWorkflowRunAttributeService({ repos });
			await service.setAttributes(context, {
				id: runId,
				attributes: Array.from({ length: 9 }, (_, index) => ({ name: `label-${index}`, value: false })),
			});

			await expect(
				service.setAttributes(context, {
					id: runId,
					attributes: [
						{ name: "label-0", value: true },
						{ name: "label-9", value: true },
						{ name: "label-10", value: true },
					],
				})
			).rejects.toMatchObject({
				code: "ATTRIBUTES_REJECTED",
				status: 400,
				message: "Attributes were rejected: the run would have 11 attributes, the maximum is 10",
			});

			expect(await service.getAttributes(context, runId)).toEqual(
				Array.from({ length: 9 }, (_, index) => ({ name: `label-${index}`, type: "boolean", value: false }))
			);
		}));

	test("changes the value of an attribute on a run that already has 10", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			for (let index = 0; index < 10; index++) {
				await seedActiveAttribute(deps, { name: `label-${index}`, type: "boolean" });
			}
			const { runId } = await seedScheduledRun(deps);
			const service = createWorkflowRunAttributeService({ repos });
			await service.setAttributes(context, {
				id: runId,
				attributes: Array.from({ length: 10 }, (_, index) => ({ name: `label-${index}`, value: false })),
			});

			await service.setAttributes(context, { id: runId, attributes: [{ name: "label-3", value: true }] });

			expect(await service.getAttributes(context, runId)).toEqual(
				Array.from({ length: 10 }, (_, index) => ({ name: `label-${index}`, type: "boolean", value: index === 3 }))
			);
		}));

	test("adds an attribute to a run that had 10 once one is removed", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			for (let index = 0; index < 10; index++) {
				await seedActiveAttribute(deps, { name: `label-${index}`, type: "boolean" });
			}
			await seedActiveAttribute(deps, { name: "reviewed", type: "boolean" });
			const { runId } = await seedScheduledRun(deps);
			const service = createWorkflowRunAttributeService({ repos });
			await service.setAttributes(context, {
				id: runId,
				attributes: Array.from({ length: 10 }, (_, index) => ({ name: `label-${index}`, value: false })),
			});
			await service.removeAttributes(context, { id: runId, names: ["label-9"] });

			await service.setAttributes(context, { id: runId, attributes: [{ name: "reviewed", value: true }] });

			expect(await service.getAttributes(context, runId)).toEqual([
				...Array.from({ length: 9 }, (_, index) => ({ name: `label-${index}`, type: "boolean", value: false })),
				{ name: "reviewed", type: "boolean", value: true },
			]);
		}));

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"lets only one of two requests at once give a run its 10th attribute",
		() =>
			withHarness(async ({ context, repos }) =>
				withRepos(async (secondaryRepos) => {
					const deps = { namespaceRequestContext: context, repos };
					for (let index = 0; index < 9; index++) {
						await seedActiveAttribute(deps, { name: `label-${index}`, type: "boolean" });
					}
					await seedActiveAttribute(deps, { name: "reviewed", type: "boolean" });
					await seedActiveAttribute(deps, { name: "urgent", type: "boolean" });
					const { runId } = await seedScheduledRun(deps);
					const service = createWorkflowRunAttributeService({ repos });
					await service.setAttributes(context, {
						id: runId,
						attributes: Array.from({ length: 9 }, (_, index) => ({ name: `label-${index}`, value: false })),
					});

					const reviewedSet = createBinaryLatch();
					const commitReviewed = createBinaryLatch();
					const primaryService = createWorkflowRunAttributeService({
						repos: {
							...repos,
							transaction: (fn) =>
								repos.transaction(async (txRepos) => {
									const result = await fn(txRepos);
									reviewedSet.signal();
									await commitReviewed.wait();
									return result;
								}),
						},
					});
					const settingReviewed = primaryService.setAttributes(context, {
						id: runId,
						attributes: [{ name: "reviewed", value: true }],
					});
					await reviewedSet.wait();

					const settingUrgent = createWorkflowRunAttributeService({ repos: secondaryRepos }).setAttributes(context, {
						id: runId,
						attributes: [{ name: "urgent", value: true }],
					});
					const settingUrgentOutcome = Promise.allSettled([settingUrgent]);
					const urgentSettledBeforeCommit = await settleWithin(settingUrgentOutcome, 100);

					commitReviewed.signal();
					await settingReviewed;
					expect(urgentSettledBeforeCommit).toBe(false);
					expect(await settingUrgentOutcome).toEqual([
						{
							status: "rejected",
							reason: expect.objectContaining({
								code: "ATTRIBUTES_REJECTED",
								message: "Attributes were rejected: the run would have 11 attributes, the maximum is 10",
							}),
						},
					]);
					expect(await service.getAttributes(context, runId)).toEqual([
						...Array.from({ length: 9 }, (_, index) => ({ name: `label-${index}`, type: "boolean", value: false })),
						{ name: "reviewed", type: "boolean", value: true },
					]);
				})
			)
	);

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"waits for a delete of the attribute that has already started, then rejects the attribute",
		() =>
			withHarness(async ({ context, repos }) =>
				withRepos(async (secondaryRepos) => {
					const deps = { namespaceRequestContext: context, repos };
					await seedActiveAttribute(deps, { name: "customer", type: "text" });
					const { runId } = await seedScheduledRun(deps);

					const attributeDeleted = createBinaryLatch();
					const commitDelete = createBinaryLatch();
					const attributeService = createAttributeService({
						repos: {
							...repos,
							transaction: (fn) =>
								repos.transaction(async (txRepos) => {
									const result = await fn(txRepos);
									attributeDeleted.signal();
									await commitDelete.wait();
									return result;
								}),
						},
					});
					const deletion = attributeService.deleteAttribute(context, "customer");
					await attributeDeleted.wait();

					const setting = createWorkflowRunAttributeService({ repos: secondaryRepos }).setAttributes(context, {
						id: runId,
						attributes: [{ name: "customer", value: "abc" }],
					});
					const settingOutcome = Promise.allSettled([setting]);
					const settledBeforeCommit = await settleWithin(settingOutcome, 100);

					commitDelete.signal();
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
			await seedActiveAttribute(deps, { name: "channel", type: "text" });
			await seedActiveAttribute(deps, { name: "customer", type: "text" });
			await seedActiveAttribute(deps, { name: "region", type: "text" });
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

			expect(await service.getAttributes(context, runId)).toEqual([{ name: "region", type: "text", value: "eu" }]);
		}));

	test("removes nothing when an attribute does not exist, and says which one", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			await seedActiveAttribute(deps, { name: "customer", type: "text" });
			const { runId } = await seedScheduledRun(deps);
			const service = createWorkflowRunAttributeService({ repos });
			await service.setAttributes(context, { id: runId, attributes: [{ name: "customer", value: "abc" }] });

			await expect(
				service.removeAttributes(context, { id: runId, names: ["customer", "custmer"] })
			).rejects.toMatchObject({
				code: "NOT_FOUND",
				message: "Attributes not found: custmer",
			});

			expect(await service.getAttributes(context, runId)).toEqual([{ name: "customer", type: "text", value: "abc" }]);
		}));

	test("does not find an attribute whose name breaks the name rule", () =>
		withHarness(async ({ context, repos }) => {
			const { runId } = await seedScheduledRun({ namespaceRequestContext: context, repos });
			const service = createWorkflowRunAttributeService({ repos });

			await expect(service.removeAttributes(context, { id: runId, names: ["cust\0mer"] })).rejects.toThrow(
				new NotFoundError("Attributes not found: cust\0mer")
			);
		}));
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
				await seedActiveAttribute({ namespaceRequestContext: context, repos }, { name: "customer", type: "text" });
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
