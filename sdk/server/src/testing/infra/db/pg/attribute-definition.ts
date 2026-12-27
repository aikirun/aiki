import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { Database } from "@aikirun/types/infra/db";
import { INTERNAL } from "@aikirun/types/symbols";

import { createPgHandle, type PgClient } from "../../../../infra/db/pg/provider";
import { attributeDefinition } from "../../../../infra/db/pg/schema";

export async function setPgAttributeDefinitionsCreatedAt(db: Database, createdAt: TimestampMs): Promise<void> {
	const client = db[INTERNAL].client as PgClient;
	await createPgHandle(client).update(attributeDefinition).set({ createdAt });
}
