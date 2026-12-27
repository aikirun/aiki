import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { Database } from "@aikirun/types/infra/db";

export async function setAttributeDefinitionsCreatedAt(db: Database, createdAt: TimestampMs): Promise<void> {
	switch (db.provider) {
		case "sqlite": {
			const { setSqliteAttributeDefinitionsCreatedAt } = await import("./sqlite/attribute-definition");
			return setSqliteAttributeDefinitionsCreatedAt(db, createdAt);
		}
		case "pg": {
			const { setPgAttributeDefinitionsCreatedAt } = await import("./pg/attribute-definition");
			return setPgAttributeDefinitionsCreatedAt(db, createdAt);
		}
		// case "mysql":
		// 	throw new Error("MySQL support not yet implemented");
		default:
			return db.provider satisfies never;
	}
}
