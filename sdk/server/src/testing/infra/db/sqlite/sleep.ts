import type { SqliteClient } from "@aikirun/lib/db/sqlite";
import type { Database } from "@aikirun/types/infra/db";
import { INTERNAL } from "@aikirun/types/symbols";
import { eq } from "drizzle-orm";

import { createSqliteHandle } from "../../../../infra/db/sqlite/provider";
import { sleep } from "../../../../infra/db/sqlite/schema";

export async function clearSqliteSleepDuration(db: Database, sleepId: string): Promise<void> {
	const client = db[INTERNAL].client as SqliteClient;
	await createSqliteHandle(client).update(sleep).set({ durationMs: null }).where(eq(sleep.id, sleepId));
}
