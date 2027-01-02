import type { SqliteClient } from "@aikirun/lib/db/sqlite";
import type { Database } from "@aikirun/types/infra/db";
import { INTERNAL } from "@aikirun/types/symbols";

import type { AnalyzableTable } from "../analyze";

export async function analyzeSqliteTable(db: Database, table: AnalyzableTable): Promise<void> {
	const client = db[INTERNAL].client as SqliteClient;
	await client.execute(`ANALYZE "${table}"`);
}
