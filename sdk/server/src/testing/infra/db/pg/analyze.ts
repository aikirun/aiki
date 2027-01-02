import type { Database } from "@aikirun/types/infra/db";
import { INTERNAL } from "@aikirun/types/symbols";

import type { PgClient } from "../../../../infra/db/pg/provider";
import type { AnalyzableTable } from "../analyze";

export async function analyzePgTable(db: Database, table: AnalyzableTable): Promise<void> {
	const client = db[INTERNAL].client as PgClient;
	await client.unsafe(`ANALYZE "${table}"`);
}
