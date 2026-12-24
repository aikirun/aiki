import { and, eq, gt, inArray } from "drizzle-orm";

import type { AttributeDefinitionRepository } from "../../types/attribute-definition";
import type { SqliteDb } from "../provider";
import { attributeDefinition } from "../schema";

export const createAttributeDefinitionRepository = (db: SqliteDb): AttributeDefinitionRepository => ({
	// The lock option is not needed here: a SQLite transaction locks the whole database for writing.
	async getByName(namespaceId, name) {
		const result = await db
			.select()
			.from(attributeDefinition)
			.where(and(eq(attributeDefinition.namespaceId, namespaceId), eq(attributeDefinition.name, name)))
			.limit(1);
		return result[0] ?? null;
	},

	// The lock option is not needed here: a SQLite transaction locks the whole database for writing.
	async listByNames(namespaceId, names) {
		return db
			.select()
			.from(attributeDefinition)
			.where(and(eq(attributeDefinition.namespaceId, namespaceId), inArray(attributeDefinition.name, names)))
			.orderBy(attributeDefinition.name);
	},

	async list(namespaceId, page) {
		const { limit, cursor } = page;
		return db
			.select()
			.from(attributeDefinition)
			.where(
				and(
					eq(attributeDefinition.namespaceId, namespaceId),
					cursor !== undefined ? gt(attributeDefinition.name, cursor.name) : undefined
				)
			)
			.orderBy(attributeDefinition.name)
			.limit(limit);
	},

	async createIfMissing(namespaceId, entries) {
		await db
			.insert(attributeDefinition)
			.values(entries.map((entry) => ({ ...entry, namespaceId })))
			.onConflictDoNothing({ target: [attributeDefinition.namespaceId, attributeDefinition.name] });
	},

	// The lock option is not needed here: a SQLite transaction locks the whole database for writing.
	async activate(namespaceId, ids) {
		await db
			.update(attributeDefinition)
			.set({ status: "active" })
			.where(
				and(
					eq(attributeDefinition.namespaceId, namespaceId),
					inArray(attributeDefinition.id, ids),
					eq(attributeDefinition.status, "inactive")
				)
			);
	},

	async deactivateByName(namespaceId, name) {
		await db
			.update(attributeDefinition)
			.set({ status: "inactive" })
			.where(
				and(
					eq(attributeDefinition.namespaceId, namespaceId),
					eq(attributeDefinition.name, name),
					eq(attributeDefinition.status, "active")
				)
			);
	},

	async deleteByName(namespaceId, name) {
		await db
			.delete(attributeDefinition)
			.where(and(eq(attributeDefinition.namespaceId, namespaceId), eq(attributeDefinition.name, name)));
	},
});
