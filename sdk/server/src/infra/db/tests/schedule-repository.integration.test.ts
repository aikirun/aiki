import { createBinaryLatch, settleWithin } from "@aikirun/lib/async";
import { asNonEmptyArray } from "@aikirun/lib/collection/array";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { Schedule, ScheduleSpec, ScheduleStatus } from "@aikirun/types/schedule";
import { ulid } from "ulidx";
import { describe, expect, test } from "vitest";

import { END_OF_TIME, withFakeClock } from "../../../testing/clock";
import { referencedWorkflowRunRowFactory } from "../../../testing/data-factory/infra/workflow-run";
import { daemonContextFactory, namespaceRequestContextFactory } from "../../../testing/data-factory/middleware/context";
import { createServiceHarness, withRepos } from "../../../testing/harness";
import { analyzeTable } from "../../../testing/infra/db/analyze";
import {
	allowsConcurrentWriteTransactions,
	writeDuringIdOrderTransaction,
} from "../../../testing/infra/db/transaction";
import {
	type SeedScheduleDeps,
	seedActiveSchedule,
	seedInactiveSchedule,
	seedPausedSchedule,
} from "../../../testing/seed/schedule";
import type { Repositories } from "../types";

const withHarness = createServiceHarness();

const ONE_MINUTE = 60_000;
const everyMinute: ScheduleSpec = { type: "interval", everyMs: ONE_MINUTE };

function orderById(a: { id: string }, b: { id: string }): number {
	return a.id < b.id ? -1 : 1;
}

async function getScheduleRow(repos: Repositories, namespaceId: NamespaceId, id: string) {
	const schedule = await repos.schedule.get(namespaceId, { id });
	if (!schedule) {
		throw new Error(`Schedule not found: ${id}`);
	}
	return schedule;
}

/** The workflow columns a joined read carries, as the activation response reported them. */
function workflowColumnsOf(schedule: Schedule) {
	return {
		workflowSource: schedule.workflowSource,
		workflowName: schedule.workflowName,
		workflowVersionId: schedule.workflowVersionId,
	};
}

describe("schedule repository bulkUpdateOccurrence", () => {
	test("leaves the schedule untouched when the expected nextRunAt does not match", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ namespaceRequestContext: context, repos });
			const currentNextRunAt = schedule.nextRunAt as TimestampMs;

			await repos.schedule.bulkUpdateOccurrence(daemonContextFactory.build(), [
				{
					filter: { id: schedule.id, nextRunAt: (currentNextRunAt - 60_000) as TimestampMs },
					update: {
						lastOccurrence: currentNextRunAt,
						nextRunAt: (currentNextRunAt + 60_000) as TimestampMs,
					},
				},
			]);

			expect(await getScheduleRow(repos, context.namespaceId, schedule.id)).toEqual(
				expect.objectContaining({
					lastOccurrence: null,
					nextRunAt: currentNextRunAt,
				})
			);
		}));

	test("advances only the schedules whose expected nextRunAt matches", () =>
		withHarness(async ({ context, repos }) => {
			const matchedSeed = await seedActiveSchedule({ namespaceRequestContext: context, repos });
			const mismatchedSeed = await seedActiveSchedule(
				{ namespaceRequestContext: context, repos },
				{ workflowName: "send-reminders" }
			);
			const matchedNextRunAt = matchedSeed.schedule.nextRunAt as TimestampMs;
			const mismatchedNextRunAt = mismatchedSeed.schedule.nextRunAt as TimestampMs;

			await repos.schedule.bulkUpdateOccurrence(daemonContextFactory.build(), [
				{
					filter: { id: matchedSeed.schedule.id, nextRunAt: matchedNextRunAt },
					update: {
						lastOccurrence: matchedNextRunAt,
						nextRunAt: (matchedNextRunAt + 60_000) as TimestampMs,
					},
				},
				{
					filter: { id: mismatchedSeed.schedule.id, nextRunAt: (mismatchedNextRunAt - 60_000) as TimestampMs },
					update: { nextRunAt: (mismatchedNextRunAt + 60_000) as TimestampMs },
				},
			]);

			expect(await getScheduleRow(repos, context.namespaceId, matchedSeed.schedule.id)).toEqual(
				expect.objectContaining({
					lastOccurrence: matchedNextRunAt,
					nextRunAt: matchedNextRunAt + 60_000,
				})
			);
			expect(await getScheduleRow(repos, context.namespaceId, mismatchedSeed.schedule.id)).toEqual(
				expect.objectContaining({
					lastOccurrence: null,
					nextRunAt: mismatchedNextRunAt,
				})
			);
		}));

	test("keeps the stored last occurrence when a matching update omits one", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ namespaceRequestContext: context, repos });
			const firstOccurrence = schedule.nextRunAt as TimestampMs;
			const secondOccurrence = (firstOccurrence + ONE_MINUTE) as TimestampMs;
			const daemonContext = daemonContextFactory.build();

			await repos.schedule.bulkUpdateOccurrence(daemonContext, [
				{
					filter: { id: schedule.id, nextRunAt: firstOccurrence },
					update: { lastOccurrence: firstOccurrence, nextRunAt: secondOccurrence },
				},
			]);
			await repos.schedule.bulkUpdateOccurrence(daemonContext, [
				{
					filter: { id: schedule.id, nextRunAt: secondOccurrence },
					update: { nextRunAt: (secondOccurrence + ONE_MINUTE) as TimestampMs },
				},
			]);

			expect(await getScheduleRow(repos, context.namespaceId, schedule.id)).toEqual(
				expect.objectContaining({
					lastOccurrence: firstOccurrence,
					nextRunAt: secondOccurrence + ONE_MINUTE,
				})
			);
		}));

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"advances schedules that another transaction is writing in id order, without a deadlock",
		() =>
			withHarness(async ({ context, db, repos: primaryRepos }) =>
				withRepos(async (secondaryRepos) => {
					const daemonContext = daemonContextFactory.build();
					// Created from the highest id to the lowest, so a write that locks the schedules in table
					// order reaches the lowest id last.
					const scheduleCount = 120;
					const schedules: { id: string; nextRunAt: TimestampMs }[] = [];
					for (let index = 0; index < scheduleCount; index++) {
						const { schedule } = await withFakeClock(1_000_000 - index, () =>
							seedActiveSchedule(
								{ namespaceRequestContext: context, repos: primaryRepos },
								{ workflowName: `send-invoices-${index}` }
							)
						);
						schedules.push({ id: schedule.id, nextRunAt: schedule.nextRunAt as TimestampMs });
					}
					await analyzeTable(db, "schedule");

					const batch = schedules.slice(-40);
					// Writes back the time each schedule already has, so the schedules still match.
					const keepNextRunAt = ({ id, nextRunAt }: { id: string; nextRunAt: TimestampMs }) => ({
						filter: { id, nextRunAt },
						update: { nextRunAt },
					});
					await writeDuringIdOrderTransaction(
						primaryRepos,
						{
							takeLowestIdRow: (txRepos) =>
								txRepos.schedule.bulkUpdateOccurrence(
									daemonContext,
									asNonEmptyArray(batch.slice(-1).map(keepNextRunAt))
								),
							takeOtherRows: (txRepos) =>
								txRepos.schedule.bulkUpdateOccurrence(
									daemonContext,
									asNonEmptyArray(batch.slice(0, -1).map(keepNextRunAt))
								),
						},
						() =>
							secondaryRepos.schedule.bulkUpdateOccurrence(
								daemonContext,
								asNonEmptyArray(
									batch.map(({ id, nextRunAt }) => ({
										filter: { id, nextRunAt },
										update: { nextRunAt: (nextRunAt + ONE_MINUTE) as TimestampMs },
									}))
								)
							)
					);

					const rows = await primaryRepos.schedule.listActiveByIds(
						daemonContext,
						asNonEmptyArray(batch.map(({ id }) => id))
					);
					expect(
						rows.map(({ schedule }) => ({ id: schedule.id, nextRunAt: schedule.nextRunAt })).sort(orderById)
					).toEqual(batch.map(({ id, nextRunAt }) => ({ id, nextRunAt: nextRunAt + ONE_MINUTE })).sort(orderById));
				})
			)
	);

	test.skipIf(!allowsConcurrentWriteTransactions())(
		"advances a schedule while another transaction is creating a run for it",
		() =>
			withHarness(async ({ context, repos: primaryRepos }) =>
				withRepos(async (secondaryRepos) => {
					const { schedule } = await seedActiveSchedule({ namespaceRequestContext: context, repos: primaryRepos });
					const row = await getScheduleRow(primaryRepos, context.namespaceId, schedule.id);
					const nextRunAt = (row.nextRunAt + ONE_MINUTE) as TimestampMs;

					const runCreated = createBinaryLatch();
					const commitPrimaryTx = createBinaryLatch();
					const primaryPromise = primaryRepos.transaction(async (txRepos) => {
						await txRepos.workflowRun.insert(
							referencedWorkflowRunRowFactory.build({
								namespaceId: context.namespaceId,
								workflowId: row.workflowId,
								scheduleId: schedule.id,
							})
						);
						runCreated.signal();
						await commitPrimaryTx.wait();
					});
					await runCreated.wait();

					// Awaited before the primary commits, so a write that waits for the primary never returns.
					await secondaryRepos.schedule.bulkUpdateOccurrence(daemonContextFactory.build(), [
						{ filter: { id: schedule.id, nextRunAt: row.nextRunAt }, update: { nextRunAt } },
					]);
					commitPrimaryTx.signal();
					await primaryPromise;

					expect(await getScheduleRow(primaryRepos, context.namespaceId, schedule.id)).toEqual(
						expect.objectContaining({ nextRunAt })
					);
				})
			)
	);
});

describe("schedule repository createIfMissing", () => {
	test("returns null and adds nothing for a second schedule with the same definition in the namespace", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ namespaceRequestContext: context, repos });
			const row = await getScheduleRow(repos, context.namespaceId, schedule.id);
			const secondScheduleId = ulid();

			expect(await repos.schedule.createIfMissing({ ...row, id: secondScheduleId })).toBeNull();
			expect(await repos.schedule.get(context.namespaceId, { id: secondScheduleId })).toBeNull();
		}));

	test("returns null and adds nothing for a second schedule with the same reference id in the namespace", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule(
				{ namespaceRequestContext: context, repos },
				{ referenceId: "monthly-close" }
			);
			const row = await getScheduleRow(repos, context.namespaceId, schedule.id);
			const secondScheduleId = ulid();

			expect(
				await repos.schedule.createIfMissing({ ...row, id: secondScheduleId, definitionHash: "another-definition" })
			).toBeNull();
			expect(await repos.schedule.get(context.namespaceId, { id: secondScheduleId })).toBeNull();
		}));

	test("returns null when another transaction commits the same definition first", () =>
		withHarness(async ({ context, repos: primaryRepos }) =>
			withRepos(async (secondaryRepos) => {
				const { schedule } = await seedActiveSchedule({ namespaceRequestContext: context, repos: primaryRepos });
				const row = await getScheduleRow(primaryRepos, context.namespaceId, schedule.id);
				const primaryScheduleId = ulid();
				const secondaryScheduleId = ulid();

				const primaryScheduleCreated = createBinaryLatch();
				const commitPrimaryTx = createBinaryLatch();

				// Transaction A creates the schedule, then stays open (uncommitted) until released.
				const primaryPromise = primaryRepos.transaction(async (txRepos) => {
					const created = await txRepos.schedule.createIfMissing({
						...row,
						id: primaryScheduleId,
						definitionHash: "another-definition",
					});
					primaryScheduleCreated.signal();
					await commitPrimaryTx.wait();
					return created;
				});
				await primaryScheduleCreated.wait();

				// Connection B creates the same definition while A is still open.
				const secondaryPromise = secondaryRepos.schedule.createIfMissing({
					...row,
					id: secondaryScheduleId,
					definitionHash: "another-definition",
				});
				// B cannot answer while A is open: A may still roll back.
				expect(await settleWithin(secondaryPromise, 100)).toBe(false);

				commitPrimaryTx.signal();
				expect(await primaryPromise).toEqual(expect.objectContaining({ id: primaryScheduleId }));
				expect(await secondaryPromise).toBeNull();
			})
		));

	test("creates the same definition in another namespace and returns it", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ namespaceRequestContext: context, repos });
			const row = await getScheduleRow(repos, context.namespaceId, schedule.id);
			const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;
			const otherScheduleId = ulid();

			expect(
				await repos.schedule.createIfMissing({ ...row, id: otherScheduleId, namespaceId: otherNamespaceId })
			).toEqual(expect.objectContaining({ id: otherScheduleId, namespaceId: otherNamespaceId }));
		}));
});

describe("schedule repository update", () => {
	test("updates the schedule matched by id and returns the row", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ namespaceRequestContext: context, repos });
			const pauseTransitionId = ulid();

			const updated = await repos.schedule.update(
				context.namespaceId,
				{ id: schedule.id },
				{ status: "paused", latestStateTransitionId: pauseTransitionId }
			);

			expect(updated).toEqual(
				expect.objectContaining({ id: schedule.id, status: "paused", latestStateTransitionId: pauseTransitionId })
			);
			expect(updated).toEqual(await getScheduleRow(repos, context.namespaceId, schedule.id));
		}));

	test("bumps the revision when the update records a state transition", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ namespaceRequestContext: context, repos });
			const rowBefore = await getScheduleRow(repos, context.namespaceId, schedule.id);

			const updated = await repos.schedule.update(
				context.namespaceId,
				{ id: schedule.id },
				{ status: "paused", latestStateTransitionId: ulid() }
			);

			expect(updated).toEqual(expect.objectContaining({ revision: rowBefore.revision + 1 }));
		}));

	test("keeps the revision when the update records no state transition", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ namespaceRequestContext: context, repos });
			const rowBefore = await getScheduleRow(repos, context.namespaceId, schedule.id);

			const updated = await repos.schedule.update(
				context.namespaceId,
				{ id: schedule.id },
				{ referenceId: "monthly-close" }
			);

			expect(updated).toEqual(expect.objectContaining({ referenceId: "monthly-close", revision: rowBefore.revision }));
		}));

	test("a null reference id in the filter matches only an unreferenced schedule", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			const referencedSchedule = await seedActiveSchedule(deps, { referenceId: "monthly-close" });
			const unreferencedSchedule = await seedActiveSchedule(deps, { workflowName: "send-reminders" });
			const referencedRowBefore = await getScheduleRow(repos, context.namespaceId, referencedSchedule.schedule.id);
			const pauseTransitionId = ulid();

			expect(
				await repos.schedule.update(
					context.namespaceId,
					{ id: unreferencedSchedule.schedule.id, referenceId: null },
					{ status: "paused", latestStateTransitionId: pauseTransitionId }
				)
			).toEqual(
				expect.objectContaining({
					id: unreferencedSchedule.schedule.id,
					status: "paused",
					latestStateTransitionId: pauseTransitionId,
				})
			);
			expect(
				await repos.schedule.update(
					context.namespaceId,
					{ id: referencedSchedule.schedule.id, referenceId: null },
					{ status: "paused", latestStateTransitionId: ulid() }
				)
			).toBeNull();
			expect(await getScheduleRow(repos, context.namespaceId, referencedSchedule.schedule.id)).toEqual(
				referencedRowBefore
			);
		}));

	test("a reference id in the filter matches only that reference", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule(
				{ namespaceRequestContext: context, repos },
				{ referenceId: "monthly-close" }
			);
			const rowBefore = await getScheduleRow(repos, context.namespaceId, schedule.id);

			expect(
				await repos.schedule.update(
					context.namespaceId,
					{ id: schedule.id, referenceId: "quarterly-close" },
					{ status: "paused", latestStateTransitionId: ulid() }
				)
			).toBeNull();
			expect(await getScheduleRow(repos, context.namespaceId, schedule.id)).toEqual(rowBefore);

			const pauseTransitionId = ulid();
			expect(
				await repos.schedule.update(
					context.namespaceId,
					{ id: schedule.id, referenceId: "monthly-close" },
					{ status: "paused", latestStateTransitionId: pauseTransitionId }
				)
			).toEqual(
				expect.objectContaining({ id: schedule.id, status: "paused", latestStateTransitionId: pauseTransitionId })
			);
		}));

	test("returns null and leaves the row when the namespace does not match", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ namespaceRequestContext: context, repos });
			const rowBefore = await getScheduleRow(repos, context.namespaceId, schedule.id);
			const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;

			expect(
				await repos.schedule.update(
					otherNamespaceId,
					{ id: schedule.id },
					{ status: "paused", latestStateTransitionId: ulid() }
				)
			).toBeNull();
			expect(await getScheduleRow(repos, context.namespaceId, schedule.id)).toEqual(rowBefore);
		}));
});

describe("schedule repository listByDefinitionHashes", () => {
	test("lists every schedule stored under one of the definition hashes", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			const invoicesSchedule = await seedActiveSchedule(deps, { workflowName: "send-invoices" });
			const remindersSchedule = await seedActiveSchedule(deps, { workflowName: "send-reminders" });
			await seedActiveSchedule(deps, { workflowName: "archive-orders" });
			const invoicesRow = await getScheduleRow(repos, context.namespaceId, invoicesSchedule.schedule.id);
			const remindersRow = await getScheduleRow(repos, context.namespaceId, remindersSchedule.schedule.id);

			const rows = await repos.schedule.listByDefinitionHashes(context.namespaceId, [
				remindersRow.definitionHash,
				"no-such-definition",
				invoicesRow.definitionHash,
			]);

			expect([...rows].sort(orderById)).toEqual([invoicesRow, remindersRow].sort(orderById));
		}));

	test("leaves out a schedule with the same definition hash in another namespace", () =>
		withHarness(async ({ context, repos }) => {
			const otherNamespaceContext = namespaceRequestContextFactory.build();
			const { schedule } = await seedActiveSchedule({ namespaceRequestContext: otherNamespaceContext, repos });
			const rowInOtherNamespace = await getScheduleRow(repos, otherNamespaceContext.namespaceId, schedule.id);

			expect(
				await repos.schedule.listByDefinitionHashes(context.namespaceId, [rowInOtherNamespace.definitionHash])
			).toEqual([]);
		}));
});

describe("schedule repository get", () => {
	test("a null reference id matches only an unreferenced schedule, and a value matches its reference", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			const referencedSchedule = await seedActiveSchedule(deps, { referenceId: "monthly-close" });
			const unreferencedSchedule = await seedActiveSchedule(deps, { workflowName: "send-reminders" });
			const referencedRow = await getScheduleRow(repos, context.namespaceId, referencedSchedule.schedule.id);
			const unreferencedRow = await getScheduleRow(repos, context.namespaceId, unreferencedSchedule.schedule.id);

			expect(await repos.schedule.get(context.namespaceId, { referenceId: null })).toEqual(unreferencedRow);
			expect(await repos.schedule.get(context.namespaceId, { referenceId: "monthly-close" })).toEqual(referencedRow);
		}));

	test("returns null from another namespace", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ namespaceRequestContext: context, repos });
			const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;

			expect(await repos.schedule.get(otherNamespaceId, { id: schedule.id })).toBeNull();
		}));
});

describe("schedule repository listByFilters", () => {
	async function getWorkflowRow(repos: Repositories, namespaceId: NamespaceId, schedule: Schedule) {
		const row = await repos.workflow.getByNameAndVersion(namespaceId, {
			name: schedule.workflowName,
			versionId: schedule.workflowVersionId,
			source: schedule.workflowSource,
		});
		if (!row) {
			throw new Error(
				`Workflow not found: ${schedule.workflowSource}:${schedule.workflowName}:${schedule.workflowVersionId}`
			);
		}
		return row;
	}

	function orderByScheduleId(a: { schedule: { id: string } }, b: { schedule: { id: string } }): number {
		return a.schedule.id < b.schedule.id ? -1 : 1;
	}

	test("lists the namespace's schedules by id with their workflow, leaving out another namespace's", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			const invoicesSchedule = await seedActiveSchedule(deps, { workflowName: "send-invoices" });
			const remindersSchedule = await seedActiveSchedule(deps, { workflowName: "send-reminders" });
			await seedActiveSchedule({ repos, namespaceRequestContext: namespaceRequestContextFactory.build() });
			const invoicesRow = await getScheduleRow(repos, context.namespaceId, invoicesSchedule.schedule.id);
			const remindersRow = await getScheduleRow(repos, context.namespaceId, remindersSchedule.schedule.id);

			const rows = await repos.schedule.listByFilters(context.namespaceId, {}, { limit: 10 });

			expect(rows).toEqual(
				[
					{ schedule: invoicesRow, workflow: workflowColumnsOf(invoicesSchedule.schedule) },
					{ schedule: remindersRow, workflow: workflowColumnsOf(remindersSchedule.schedule) },
				].sort(orderByScheduleId)
			);
		}));

	test("narrows to the given status", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			await seedActiveSchedule(deps, { workflowName: "send-invoices" });
			const pausedSchedule = await seedPausedSchedule(deps, { workflowName: "send-reminders" });
			await seedInactiveSchedule(deps, { workflowName: "archive-orders" });
			const pausedRow = await getScheduleRow(repos, context.namespaceId, pausedSchedule.schedule.id);

			expect(await repos.schedule.listByFilters(context.namespaceId, { status: "paused" }, { limit: 10 })).toEqual([
				{ schedule: pausedRow, workflow: workflowColumnsOf(pausedSchedule.schedule) },
			]);
		}));

	test("narrows to the given workflow", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			const invoicesSchedule = await seedActiveSchedule(deps, { workflowName: "send-invoices" });
			await seedActiveSchedule(deps, { workflowName: "send-reminders" });
			const invoicesRow = await getScheduleRow(repos, context.namespaceId, invoicesSchedule.schedule.id);
			const invoicesWorkflow = await getWorkflowRow(repos, context.namespaceId, invoicesSchedule.schedule);

			expect(
				await repos.schedule.listByFilters(context.namespaceId, { workflowId: invoicesWorkflow.id }, { limit: 10 })
			).toEqual([{ schedule: invoicesRow, workflow: workflowColumnsOf(invoicesSchedule.schedule) }]);
		}));

	test("narrows to the given reference id", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			const referencedSchedule = await seedActiveSchedule(deps, { referenceId: "monthly-close" });
			await seedActiveSchedule(deps, { workflowName: "send-reminders" });
			const referencedRow = await getScheduleRow(repos, context.namespaceId, referencedSchedule.schedule.id);

			expect(
				await repos.schedule.listByFilters(context.namespaceId, { referenceId: "monthly-close" }, { limit: 10 })
			).toEqual([{ schedule: referencedRow, workflow: workflowColumnsOf(referencedSchedule.schedule) }]);
		}));

	test("narrows to the given id", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			const invoicesSchedule = await seedActiveSchedule(deps, { workflowName: "send-invoices" });
			await seedActiveSchedule(deps, { workflowName: "send-reminders" });
			const invoicesRow = await getScheduleRow(repos, context.namespaceId, invoicesSchedule.schedule.id);

			expect(
				await repos.schedule.listByFilters(context.namespaceId, { id: invoicesSchedule.schedule.id }, { limit: 10 })
			).toEqual([{ schedule: invoicesRow, workflow: workflowColumnsOf(invoicesSchedule.schedule) }]);
		}));

	test("starts after the cursor and stops at the limit", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			const base = Date.now();
			const firstSchedule = await withFakeClock(base, () =>
				seedActiveSchedule(deps, { workflowName: "send-invoices" })
			);
			const secondSchedule = await withFakeClock(base + 1, () =>
				seedActiveSchedule(deps, { workflowName: "send-reminders" })
			);
			await withFakeClock(base + 2, () => seedActiveSchedule(deps, { workflowName: "archive-orders" }));

			expect(
				await repos.schedule.listByFilters(
					context.namespaceId,
					{},
					{ limit: 1, cursor: { id: firstSchedule.schedule.id } }
				)
			).toEqual([expect.objectContaining({ schedule: expect.objectContaining({ id: secondSchedule.schedule.id }) })]);
		}));
});

describe("schedule repository listActiveByIds", () => {
	test("lists only the active schedules among the ids, with their workflow", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			const activeSchedule = await seedActiveSchedule(deps, { workflowName: "send-invoices" });
			const pausedSchedule = await seedPausedSchedule(deps, { workflowName: "send-reminders" });
			const inactiveSchedule = await seedInactiveSchedule(deps, { workflowName: "archive-orders" });
			const activeRow = await getScheduleRow(repos, context.namespaceId, activeSchedule.schedule.id);
			const absentScheduleId = ulid();

			expect(
				await repos.schedule.listActiveByIds(daemonContextFactory.build(), [
					activeSchedule.schedule.id,
					pausedSchedule.schedule.id,
					inactiveSchedule.schedule.id,
					absentScheduleId,
				])
			).toEqual([{ schedule: activeRow, workflow: workflowColumnsOf(activeSchedule.schedule) }]);
		}));
});

describe("schedule repository listDueSchedules", () => {
	test("lists active schedules due at the cutoff and skips one due after it", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			const now = Date.now();
			const dueAtCutoffSchedule = await withFakeClock(now, () =>
				seedActiveSchedule(deps, { workflowName: "send-invoices", spec: everyMinute })
			);
			await withFakeClock(now + 1, () =>
				seedActiveSchedule(deps, { workflowName: "send-reminders", spec: everyMinute })
			);
			const daemonContext = daemonContextFactory.build();
			const cutoff = (now + ONE_MINUTE) as TimestampMs;

			expect(await repos.schedule.listDueSchedules(daemonContext, cutoff, 10)).toEqual([
				expect.objectContaining({
					schedule: expect.objectContaining({ id: dueAtCutoffSchedule.schedule.id, nextRunAt: cutoff }),
				}),
			]);
			expect(await repos.schedule.listDueSchedules(daemonContext, (cutoff - 1) as TimestampMs, 10)).toEqual([]);
		}));

	const seedScheduleByOtherStatus = {
		paused: seedPausedSchedule,
		inactive: seedInactiveSchedule,
	} satisfies Record<Exclude<ScheduleStatus, "active">, (deps: SeedScheduleDeps) => Promise<{ schedule: Schedule }>>;

	for (const [status, seedSchedule] of Object.entries(seedScheduleByOtherStatus)) {
		test(`does not list a due ${status} schedule`, () =>
			withHarness(async ({ context, repos }) => {
				await seedSchedule({ namespaceRequestContext: context, repos });

				expect(await repos.schedule.listDueSchedules(daemonContextFactory.build(), END_OF_TIME, 10)).toEqual([]);
			}));
	}

	test("lists due schedules by next run time and resumes past a cursor", () =>
		withHarness(async ({ context, repos }) => {
			const deps = { namespaceRequestContext: context, repos };
			const now = Date.now();
			const firstDueSchedule = await withFakeClock(now, () =>
				seedActiveSchedule(deps, { workflowName: "send-invoices", spec: everyMinute })
			);
			const secondDueSchedule = await withFakeClock(now + 1, () =>
				seedActiveSchedule(deps, { workflowName: "send-reminders", spec: everyMinute })
			);
			const thirdDueSchedule = await withFakeClock(now + 2, () =>
				seedActiveSchedule(deps, { workflowName: "archive-orders", spec: everyMinute })
			);
			const daemonContext = daemonContextFactory.build();
			const cutoff = (now + 2 + ONE_MINUTE) as TimestampMs;

			expect(await repos.schedule.listDueSchedules(daemonContext, cutoff, 2)).toEqual([
				expect.objectContaining({
					schedule: expect.objectContaining({ id: firstDueSchedule.schedule.id, nextRunAt: now + ONE_MINUTE }),
				}),
				expect.objectContaining({
					schedule: expect.objectContaining({ id: secondDueSchedule.schedule.id, nextRunAt: now + 1 + ONE_MINUTE }),
				}),
			]);
			expect(
				await repos.schedule.listDueSchedules(daemonContext, cutoff, 2, {
					order: now + 1 + ONE_MINUTE,
					id: secondDueSchedule.schedule.id,
					maxSeenId: secondDueSchedule.schedule.id,
				})
			).toEqual([
				expect.objectContaining({
					schedule: expect.objectContaining({ id: thirdDueSchedule.schedule.id, nextRunAt: now + 2 + ONE_MINUTE }),
				}),
			]);
		}));
});

describe("schedule repository getByIdWithWorkflow", () => {
	test("returns the schedule with its workflow in its namespace and null from another namespace", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ namespaceRequestContext: context, repos });
			const row = await getScheduleRow(repos, context.namespaceId, schedule.id);
			const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;

			expect(await repos.schedule.getByIdWithWorkflow(context.namespaceId, schedule.id)).toEqual({
				schedule: row,
				workflow: workflowColumnsOf(schedule),
			});
			expect(await repos.schedule.getByIdWithWorkflow(otherNamespaceId, schedule.id)).toBeNull();
		}));
});

describe("schedule repository getByReferenceIdWithWorkflow", () => {
	test("returns the schedule with its workflow by reference in its namespace and null from another namespace", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule(
				{ namespaceRequestContext: context, repos },
				{ referenceId: "monthly-close" }
			);
			const row = await getScheduleRow(repos, context.namespaceId, schedule.id);
			const otherNamespaceId = namespaceRequestContextFactory.build().namespaceId;

			expect(await repos.schedule.getByReferenceIdWithWorkflow(context.namespaceId, "monthly-close")).toEqual({
				schedule: row,
				workflow: workflowColumnsOf(schedule),
			});
			expect(await repos.schedule.getByReferenceIdWithWorkflow(otherNamespaceId, "monthly-close")).toBeNull();
		}));
});
