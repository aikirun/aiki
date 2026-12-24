import type { AttributeType } from "@aikirun/types/attribute";
import type { Database } from "@aikirun/types/infra/db";

export interface SystemAttributeDefinition {
	id: string;
	name: string;
	type: AttributeType;
}

export async function insertSystemAttributeDefinition(
	db: Database,
	definition: SystemAttributeDefinition
): Promise<void> {
	switch (db.provider) {
		case "sqlite": {
			const { insertSqliteSystemAttributeDefinition } = await import("./sqlite/attribute-definition");
			return insertSqliteSystemAttributeDefinition(db, definition);
		}
		case "pg": {
			const { insertPgSystemAttributeDefinition } = await import("./pg/attribute-definition");
			return insertPgSystemAttributeDefinition(db, definition);
		}
		// case "mysql":
		// 	throw new Error("MySQL support not yet implemented");
		default:
			return db.provider satisfies never;
	}
}
