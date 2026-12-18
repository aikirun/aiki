import type { Database } from "@aikirun/types/infra/db";
import { INTERNAL } from "@aikirun/types/symbols";
import { eq } from "drizzle-orm";

import { createPgHandle, type PgClient } from "../../../../infra/db/pg/provider";
import { sleep } from "../../../../infra/db/pg/schema";

export async function clearPgSleepDuration(db: Database, sleepId: string): Promise<void> {
	const client = db[INTERNAL].client as PgClient;
	await createPgHandle(client).update(sleep).set({ durationMs: null }).where(eq(sleep.id, sleepId));
}
