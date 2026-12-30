import { and, eq, gt, lt, sql } from "drizzle-orm";

import type { PgDb } from "../provider";
import { scheduleStateTransition } from "../schema";

export type ScheduleStateTransitionRow = typeof scheduleStateTransition.$inferSelect;
export type ScheduleStateTransitionRowInsert = typeof scheduleStateTransition.$inferInsert;
export type ScheduleStateTransitionListCursor = Pick<ScheduleStateTransitionRow, "id" | "revision">;

export const createScheduleStateTransitionRepository = (db: PgDb) => ({
	async append(input: ScheduleStateTransitionRowInsert): Promise<void> {
		await db.insert(scheduleStateTransition).values(input);
	},

	async listByScheduleId(
		scheduleId: string,
		limit = 50,
		cursor?: ScheduleStateTransitionListCursor,
		sort?: { order: "asc" | "desc" }
	): Promise<ScheduleStateTransitionRow[]> {
		const order = sort?.order ?? "desc";
		const sortOrder = sql.raw(order);
		const comesAfterCursor = order === "asc" ? gt : lt;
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
			.orderBy(sql`${scheduleStateTransition.revision} ${sortOrder}`, sql`${scheduleStateTransition.id} ${sortOrder}`)
			.limit(limit);
	},
});

export type ScheduleStateTransitionRepository = ReturnType<typeof createScheduleStateTransitionRepository>;
