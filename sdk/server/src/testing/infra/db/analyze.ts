import type { Database } from "@aikirun/types/infra/db";

export type AnalyzableTable = "schedule" | "workflow_run" | "workflow_run_outbox";

/**
 * Updates the statistics the database chooses query plans from. Without them it may look the rows of
 * a batch up one by one, in the order they are listed, and a test of the lock order proves nothing.
 */
export async function analyzeTable(db: Database, table: AnalyzableTable): Promise<void> {
	switch (db.provider) {
		case "sqlite": {
			const { analyzeSqliteTable } = await import("./sqlite/analyze");
			return analyzeSqliteTable(db, table);
		}
		case "pg": {
			const { analyzePgTable } = await import("./pg/analyze");
			return analyzePgTable(db, table);
		}
		// case "mysql":
		// 	throw new Error("MySQL support not yet implemented");
		default:
			return db.provider satisfies never;
	}
}
