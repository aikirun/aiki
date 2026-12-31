import type { NamespaceId } from "@aikirun/types/namespace";
import { ulid } from "ulidx";
import { describe, expect, test } from "vitest";

import { createScheduleService } from "../../../service/schedule-service";
import { createServiceHarness } from "../../../testing/harness";
import { seedActiveSchedule } from "../../../testing/seed/schedule";
import type { Repositories } from "../types";

const withHarness = createServiceHarness();

const ONE_MINUTE = 60_000;

describe("schedule state transition repository listByScheduleId", () => {
	async function getScheduleRow(repos: Repositories, namespaceId: NamespaceId, id: string) {
		const schedule = await repos.schedule.get(namespaceId, { id });
		if (!schedule) {
			throw new Error(`Schedule not found: ${id}`);
		}
		return schedule;
	}

	test("lists the schedule's transitions newest first", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ repos, namespaceRequestContext: context });
			const scheduleService = createScheduleService({ repos });
			await scheduleService.pauseSchedule(context.namespaceId, schedule.id);

			expect(await repos.scheduleStateTransition.listByScheduleId(schedule.id)).toEqual([
				expect.objectContaining({ scheduleId: schedule.id, state: { status: "paused" } }),
				expect.objectContaining({
					scheduleId: schedule.id,
					state: { status: "active", reason: "activated" },
				}),
			]);
		}));

	test("lists oldest first when asked", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ repos, namespaceRequestContext: context });
			const scheduleService = createScheduleService({ repos });
			await scheduleService.pauseSchedule(context.namespaceId, schedule.id);

			expect(
				await repos.scheduleStateTransition.listByScheduleId(schedule.id, 50, undefined, { order: "asc" })
			).toEqual([
				expect.objectContaining({ scheduleId: schedule.id, state: { status: "active", reason: "activated" } }),
				expect.objectContaining({ scheduleId: schedule.id, state: { status: "paused" } }),
			]);
		}));

	test("lists a transition by its revision even when its id is older", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ repos, namespaceRequestContext: context });
			const scheduleService = createScheduleService({ repos });
			await scheduleService.pauseSchedule(context.namespaceId, schedule.id);
			const pausedRow = await repos.schedule.get(context.namespaceId, { id: schedule.id });
			if (!pausedRow) {
				throw new Error(`Schedule not found: ${schedule.id}`);
			}
			const olderResumeTransitionId = ulid(Date.now() - ONE_MINUTE);
			await repos.scheduleStateTransition.append({
				id: olderResumeTransitionId,
				scheduleId: schedule.id,
				revision: pausedRow.revision + 1,
				state: { status: "active", reason: "resumed" },
			});

			expect(
				await repos.scheduleStateTransition.listByScheduleId(schedule.id, 50, undefined, { order: "asc" })
			).toEqual([
				expect.objectContaining({ state: { status: "active", reason: "activated" } }),
				expect.objectContaining({ state: { status: "paused" } }),
				expect.objectContaining({ id: olderResumeTransitionId }),
			]);
		}));

	test("lists the transitions after the cursor in the requested order, up to the limit", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ repos, namespaceRequestContext: context });
			const scheduleService = createScheduleService({ repos });
			// A schedule row points at its latest transition, which carries the row's revision.
			const activatedRow = await getScheduleRow(repos, context.namespaceId, schedule.id);
			await scheduleService.pauseSchedule(context.namespaceId, schedule.id);
			const pausedRow = await getScheduleRow(repos, context.namespaceId, schedule.id);
			await scheduleService.resumeSchedule(context.namespaceId, schedule.id);

			expect(
				await repos.scheduleStateTransition.listByScheduleId(schedule.id, 50, {
					id: pausedRow.latestStateTransitionId,
					revision: pausedRow.revision,
				})
			).toEqual([expect.objectContaining({ state: { status: "active", reason: "activated" } })]);
			expect(
				await repos.scheduleStateTransition.listByScheduleId(
					schedule.id,
					1,
					{ id: activatedRow.latestStateTransitionId, revision: activatedRow.revision },
					{ order: "asc" }
				)
			).toEqual([expect.objectContaining({ state: { status: "paused" } })]);
		}));

	test("leaves out other schedules' transitions", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ repos, namespaceRequestContext: context });
			await seedActiveSchedule({ repos, namespaceRequestContext: context }, { workflowName: "reconcile-ledger" });

			expect(await repos.scheduleStateTransition.listByScheduleId(schedule.id)).toEqual([
				expect.objectContaining({ scheduleId: schedule.id, state: { status: "active", reason: "activated" } }),
			]);
		}));
});
