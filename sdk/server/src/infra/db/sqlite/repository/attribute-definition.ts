import { and, eq, gt, inArray } from "drizzle-orm";

import type { AttributeDefinitionRepository } from "../../types/attribute-definition";
import type { SqliteDb } from "../provider";
import { attributeDefinition } from "../schema";

export const createAttributeDefinitionRepository = (db: SqliteDb): AttributeDefinitionRepository => ({
	async getByName(namespaceId, name) {
		const result = await db
			.select()
			.from(attributeDefinition)
			.where(and(eq(attributeDefinition.namespaceId, namespaceId), eq(attributeDefinition.name, name)))
			.limit(1);
		return result[0] ?? null;
	},

	async listByNames(namespaceId, names) {
		return db
			.select()
			.from(attributeDefinition)
			.where(and(eq(attributeDefinition.namespaceId, namespaceId), inArray(attributeDefinition.name, names)));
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

	// Needs no row lock: a transaction holds the database's write lock from its start.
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
		const deleted = await db
			.delete(attributeDefinition)
			.where(and(eq(attributeDefinition.namespaceId, namespaceId), eq(attributeDefinition.name, name)))
			.returning({ id: attributeDefinition.id });
		return deleted.length > 0;
	},
});
