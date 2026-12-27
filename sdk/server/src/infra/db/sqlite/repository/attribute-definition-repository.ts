import { and, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";

import { isNamedAttributeDefinition } from "../../../../lib/attribute";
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
		return result.find(isNamedAttributeDefinition) ?? null;
	},

	async listByNames(namespaceId, names) {
		const result = await db
			.select()
			.from(attributeDefinition)
			.where(and(eq(attributeDefinition.namespaceId, namespaceId), inArray(attributeDefinition.name, names)));
		return result.filter(isNamedAttributeDefinition);
	},

	async listNamed(namespaceId, page) {
		const { limit, cursor } = page;
		const result = await db
			.select()
			.from(attributeDefinition)
			.where(
				and(
					eq(attributeDefinition.namespaceId, namespaceId),
					cursor !== undefined ? gt(attributeDefinition.name, cursor.name) : isNotNull(attributeDefinition.name)
				)
			)
			.orderBy(attributeDefinition.name)
			.limit(limit);
		return result.filter(isNamedAttributeDefinition);
	},

	async list(namespaceId) {
		return db
			.select()
			.from(attributeDefinition)
			.where(eq(attributeDefinition.namespaceId, namespaceId))
			.orderBy(attributeDefinition.type, attributeDefinition.columnNumber);
	},

	async createIfMissing(namespaceId, entries) {
		await db
			.insert(attributeDefinition)
			.values(entries.map((entry) => ({ ...entry, namespaceId })))
			.onConflictDoNothing({
				target: [attributeDefinition.namespaceId, attributeDefinition.type, attributeDefinition.columnNumber],
			});
	},

	async lockFirstColumn() {},

	async activate(namespaceId, entries) {
		await db
			.insert(attributeDefinition)
			.values(entries.map((entry) => ({ ...entry, namespaceId, status: "active" as const })))
			.onConflictDoUpdate({
				target: [attributeDefinition.namespaceId, attributeDefinition.type, attributeDefinition.columnNumber],
				set: {
					name: sql`excluded.name`,
					status: sql`excluded.status`,
					createdAt: sql`CASE WHEN ${attributeDefinition.name} IS NULL THEN excluded.created_at ELSE ${attributeDefinition.createdAt} END`,
					updatedAt: sql`excluded.updated_at`,
				},
			});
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

	async releaseColumnByName(namespaceId, name) {
		await db
			.update(attributeDefinition)
			.set({ name: null, status: null })
			.where(and(eq(attributeDefinition.namespaceId, namespaceId), eq(attributeDefinition.name, name)));
	},
});
