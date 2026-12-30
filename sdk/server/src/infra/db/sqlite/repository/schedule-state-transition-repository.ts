import { and, asc, desc, eq, gt, lt, sql } from "drizzle-orm";

import type { ScheduleStateTransitionRepository } from "../../types/schedule-state-transition";
import type { SqliteDb } from "../provider";
import { scheduleStateTransition } from "../schema";

export const createScheduleStateTransitionRepository = (db: SqliteDb): ScheduleStateTransitionRepository => ({
	async append(input) {
		await db.insert(scheduleStateTransition).values(input);
	},

	async listByScheduleId(scheduleId, limit = 50, cursor, sort) {
		const direction = sort?.order === "asc" ? asc : desc;
		const comesAfterCursor = sort?.order === "asc" ? gt : lt;
		return db
			.select()
			.from(scheduleStateTransition)
			.where(
				and(
					eq(scheduleStateTransition.scheduleId, scheduleId),
					cursor
						? comesAfterCursor(
								sql`(${scheduleStateTransition.revision}, ${scheduleStateTransition.id})`,
								sql`(${cursor.revision}, ${cursor.id})`
							)
						: undefined
				)
			)
			.orderBy(direction(scheduleStateTransition.revision), direction(scheduleStateTransition.id))
			.limit(limit);
	},
});
