import { asc, count, desc, eq } from "drizzle-orm";

import type { ScheduleStateTransitionRepository } from "../../types/schedule-state-transition";
import type { SqliteDb } from "../provider";
import { scheduleStateTransition } from "../schema";

export const createScheduleStateTransitionRepository = (db: SqliteDb): ScheduleStateTransitionRepository => ({
	async append(input) {
		await db.insert(scheduleStateTransition).values(input);
	},

	async listByScheduleId(scheduleId, limit = 50, offset = 0, sort) {
		const direction = sort?.order === "asc" ? asc : desc;

		const [rows, countResult] = await Promise.all([
			db
				.select()
				.from(scheduleStateTransition)
				.where(eq(scheduleStateTransition.scheduleId, scheduleId))
				.orderBy(direction(scheduleStateTransition.revision), direction(scheduleStateTransition.id))
				.limit(limit)
				.offset(offset),
			db
				.select({ count: count() })
				.from(scheduleStateTransition)
				.where(eq(scheduleStateTransition.scheduleId, scheduleId)),
		]);

		return { rows, total: countResult[0]?.count ?? 0 };
	},
});
