import type { Database } from "@aikirun/types/infra/db";

/** Leaves the sleep without a requested duration, as a server that did not store durations recorded it. */
export async function clearSleepDuration(db: Database, sleepId: string): Promise<void> {
	switch (db.provider) {
		case "sqlite": {
			const { clearSqliteSleepDuration } = await import("./sqlite/sleep");
			return clearSqliteSleepDuration(db, sleepId);
		}
		case "pg": {
			const { clearPgSleepDuration } = await import("./pg/sleep");
			return clearPgSleepDuration(db, sleepId);
		}
		// case "mysql":
		// 	throw new Error("MySQL support not yet implemented");
		default:
			return db.provider satisfies never;
	}
}
