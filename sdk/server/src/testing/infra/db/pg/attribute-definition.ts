import type { Database } from "@aikirun/types/infra/db";
import { INTERNAL } from "@aikirun/types/symbols";

import { createPgHandle, type PgClient } from "../../../../infra/db/pg/provider";
import { attributeDefinition } from "../../../../infra/db/pg/schema";
import type { SystemAttributeDefinition } from "../attribute-definition";

export async function insertPgSystemAttributeDefinition(
	db: Database,
	definition: SystemAttributeDefinition
): Promise<void> {
	const client = db[INTERNAL].client as PgClient;
	await createPgHandle(client)
		.insert(attributeDefinition)
		.values({ ...definition, namespaceId: null, status: "active" });
}
