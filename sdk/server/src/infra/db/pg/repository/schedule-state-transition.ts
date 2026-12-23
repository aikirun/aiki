import { count, eq, sql } from "drizzle-orm";

import type { PgDb } from "../provider";
import { scheduleStateTransition } from "../schema";

export type ScheduleStateTransitionRow = typeof scheduleStateTransition.$inferSelect;
export type ScheduleStateTransitionRowInsert = typeof scheduleStateTransition.$inferInsert;

export const createScheduleStateTransitionRepository = (db: PgDb) => ({
	async append(input: ScheduleStateTransitionRowInsert): Promise<void> {
		await db.insert(scheduleStateTransition).values(input);
	},

	async listByScheduleId(
		scheduleId: string,
		limit = 50,
		offset = 0,
		sort?: { order: "asc" | "desc" }
	): Promise<{ rows: ScheduleStateTransitionRow[]; total: number }> {
		const sortOrder = sql.raw(sort?.order ?? "desc");

		const [rows, countResult] = await Promise.all([
			db
				.select()
				.from(scheduleStateTransition)
				.where(eq(scheduleStateTransition.scheduleId, scheduleId))
				.orderBy(sql`${scheduleStateTransition.revision} ${sortOrder}`, sql`${scheduleStateTransition.id} ${sortOrder}`)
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

export type ScheduleStateTransitionRepository = ReturnType<typeof createScheduleStateTransitionRepository>;
