import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import type { AttributeListCursor } from "@aikirun/types/api/attribute";
import type { NamespaceId } from "@aikirun/types/namespace";
import { and, eq, gt, inArray } from "drizzle-orm";

import type { PgDb } from "../provider";
import { attributeDefinition } from "../schema";

export type AttributeDefinitionRow = typeof attributeDefinition.$inferSelect;
export type AttributeDefinitionRowInsert = Omit<typeof attributeDefinition.$inferInsert, "namespaceId">;

export const createAttributeDefinitionRepository = (db: PgDb) => ({
	async getByName(
		namespaceId: NamespaceId,
		name: string,
		options?: { lock?: "update" }
	): Promise<AttributeDefinitionRow | null> {
		const query = db
			.select()
			.from(attributeDefinition)
			.where(and(eq(attributeDefinition.namespaceId, namespaceId), eq(attributeDefinition.name, name)))
			.limit(1);
		const result = options?.lock ? await query.for(options.lock) : await query;
		return result[0] ?? null;
	},

	async listByNames(
		namespaceId: NamespaceId,
		names: NonEmptyArray<string>,
		options?: { lock?: "key share" }
	): Promise<AttributeDefinitionRow[]> {
		// Locks the rows in name order, so that two transactions locking the same
		// attributes cannot each wait for the other.
		const query = db
			.select()
			.from(attributeDefinition)
			.where(and(eq(attributeDefinition.namespaceId, namespaceId), inArray(attributeDefinition.name, names)))
			.orderBy(attributeDefinition.name);
		return options?.lock ? query.for(options.lock) : query;
	},

	async list(
		namespaceId: NamespaceId,
		page: { limit: number; cursor?: AttributeListCursor }
	): Promise<AttributeDefinitionRow[]> {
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

	async createIfMissing(namespaceId: NamespaceId, entries: NonEmptyArray<AttributeDefinitionRowInsert>): Promise<void> {
		// Inserted in name order whatever order entries come in, so that two transactions
		// inserting the same names cannot each wait for the other.
		const rows = entries.map((entry) => ({ ...entry, namespaceId })).sort((a, b) => (a.name < b.name ? -1 : 1));
		await db
			.insert(attributeDefinition)
			.values(rows)
			.onConflictDoNothing({ target: [attributeDefinition.namespaceId, attributeDefinition.name] });
	},

	async activate(namespaceId: NamespaceId, ids: NonEmptyArray<string>): Promise<void> {
		// Locked in name order whatever order ids come in, so that two transactions
		// activating the same names cannot each wait for the other.
		const inactiveIds = db
			.select({ id: attributeDefinition.id })
			.from(attributeDefinition)
			.where(
				and(
					eq(attributeDefinition.namespaceId, namespaceId),
					inArray(attributeDefinition.id, ids),
					eq(attributeDefinition.status, "inactive")
				)
			)
			.orderBy(attributeDefinition.name)
			.for("update");
		await db.update(attributeDefinition).set({ status: "active" }).where(inArray(attributeDefinition.id, inactiveIds));
	},

	async deactivateByName(namespaceId: NamespaceId, name: string): Promise<void> {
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

	async deleteByName(namespaceId: NamespaceId, name: string): Promise<void> {
		await db
			.delete(attributeDefinition)
			.where(and(eq(attributeDefinition.namespaceId, namespaceId), eq(attributeDefinition.name, name)));
	},
});

export type AttributeDefinitionRepository = ReturnType<typeof createAttributeDefinitionRepository>;
