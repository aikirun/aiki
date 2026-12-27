import type { SqliteClient } from "@aikirun/lib/db/sqlite";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { Database } from "@aikirun/types/infra/db";
import { INTERNAL } from "@aikirun/types/symbols";

import { createSqliteHandle } from "../../../../infra/db/sqlite/provider";
import { attributeDefinition } from "../../../../infra/db/sqlite/schema";

export async function setSqliteAttributeDefinitionsCreatedAt(db: Database, createdAt: TimestampMs): Promise<void> {
	const client = db[INTERNAL].client as SqliteClient;
	await createSqliteHandle(client).update(attributeDefinition).set({ createdAt });
}
