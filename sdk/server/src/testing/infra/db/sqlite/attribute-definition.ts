import type { SqliteClient } from "@aikirun/lib/db/sqlite";
import type { Database } from "@aikirun/types/infra/db";
import { INTERNAL } from "@aikirun/types/symbols";

import { createSqliteHandle } from "../../../../infra/db/sqlite/provider";
import { attributeDefinition } from "../../../../infra/db/sqlite/schema";
import type { SystemAttributeDefinition } from "../attribute-definition";

export async function insertSqliteSystemAttributeDefinition(
	db: Database,
	definition: SystemAttributeDefinition
): Promise<void> {
	const client = db[INTERNAL].client as SqliteClient;
	await createSqliteHandle(client)
		.insert(attributeDefinition)
		.values({ ...definition, namespaceId: null, status: "active" });
}
