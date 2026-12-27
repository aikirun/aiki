import { ulid } from "ulidx";
import { describe, expect, test } from "vitest";

import { createScheduleService } from "../../../service/schedule-service";
import { createServiceHarness } from "../../../testing/harness";
import { seedActiveSchedule } from "../../../testing/seed/schedule";

const withHarness = createServiceHarness();

const ONE_MINUTE = 60_000;

describe("schedule state transition repository listByScheduleId", () => {
	test("lists the schedule's transitions newest first with the total", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ repos, namespaceRequestContext: context });
			const scheduleService = createScheduleService({ repos });
			await scheduleService.pauseSchedule(context.namespaceId, schedule.id);

			expect(await repos.scheduleStateTransition.listByScheduleId(schedule.id)).toEqual({
				rows: [
					expect.objectContaining({ scheduleId: schedule.id, state: { status: "paused" } }),
					expect.objectContaining({
						scheduleId: schedule.id,
						state: { status: "active", reason: "activated" },
					}),
				],
				total: 2,
			});
		}));

	test("lists oldest first when asked", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ repos, namespaceRequestContext: context });
			const scheduleService = createScheduleService({ repos });
			await scheduleService.pauseSchedule(context.namespaceId, schedule.id);

			expect(await repos.scheduleStateTransition.listByScheduleId(schedule.id, 50, 0, { order: "asc" })).toEqual({
				rows: [
					expect.objectContaining({ scheduleId: schedule.id, state: { status: "active", reason: "activated" } }),
					expect.objectContaining({ scheduleId: schedule.id, state: { status: "paused" } }),
				],
				total: 2,
			});
		}));

	test("pages by limit and offset and still reports the full total", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ repos, namespaceRequestContext: context });
			const scheduleService = createScheduleService({ repos });
			await scheduleService.pauseSchedule(context.namespaceId, schedule.id);
			await scheduleService.resumeSchedule(context.namespaceId, schedule.id);

			expect(await repos.scheduleStateTransition.listByScheduleId(schedule.id, 1, 1)).toEqual({
				rows: [expect.objectContaining({ scheduleId: schedule.id, state: { status: "paused" } })],
				total: 3,
			});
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

			expect(await repos.scheduleStateTransition.listByScheduleId(schedule.id, 50, 0, { order: "asc" })).toEqual({
				rows: [
					expect.objectContaining({ state: { status: "active", reason: "activated" } }),
					expect.objectContaining({ state: { status: "paused" } }),
					expect.objectContaining({ id: olderResumeTransitionId }),
				],
				total: 3,
			});
		}));

	test("leaves out other schedules' transitions", () =>
		withHarness(async ({ context, repos }) => {
			const { schedule } = await seedActiveSchedule({ repos, namespaceRequestContext: context });
			await seedActiveSchedule({ repos, namespaceRequestContext: context }, { workflowName: "reconcile-ledger" });

			expect(await repos.scheduleStateTransition.listByScheduleId(schedule.id)).toEqual({
				rows: [expect.objectContaining({ scheduleId: schedule.id, state: { status: "active", reason: "activated" } })],
				total: 1,
			});
		}));
});
