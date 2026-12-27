import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import type { RequiredNonNullableProp } from "@aikirun/lib/object";
import type { AttributeListCursor } from "@aikirun/types/api/attribute";
import { ATTRIBUTE_TYPES } from "@aikirun/types/attribute";
import type { NamespaceId } from "@aikirun/types/namespace";
import { and, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";

import { isNamedAttributeDefinition } from "../../../../lib/attribute";
import type { PgDb } from "../provider";
import { attributeDefinition } from "../schema";

export type AttributeDefinitionRow = typeof attributeDefinition.$inferSelect;
export type AttributeDefinitionRowInsert = Pick<
	typeof attributeDefinition.$inferInsert,
	"id" | "type" | "columnNumber"
>;
export type NamedAttributeDefinitionRow = RequiredNonNullableProp<AttributeDefinitionRow, "name" | "status">;

// Lock and write definitions in this order. Transactions that take the same rows in
// different orders can deadlock. Name order is not safe, because a row's name can change
// while a transaction waits for it. Its type and column number never change.
const COLUMN_ORDER = [attributeDefinition.type, attributeDefinition.columnNumber];

function compareColumnOrder(a: AttributeDefinitionRowInsert, b: AttributeDefinitionRowInsert): number {
	return ATTRIBUTE_TYPES.indexOf(a.type) - ATTRIBUTE_TYPES.indexOf(b.type) || a.columnNumber - b.columnNumber;
}

export const createAttributeDefinitionRepository = (db: PgDb) => ({
	async getByName(
		namespaceId: NamespaceId,
		name: string,
		options?: { lock?: "update" }
	): Promise<NamedAttributeDefinitionRow | null> {
		const query = db
			.select()
			.from(attributeDefinition)
			.where(and(eq(attributeDefinition.namespaceId, namespaceId), eq(attributeDefinition.name, name)))
			.limit(1);
		const result = options?.lock ? await query.for(options.lock) : await query;
		return result.find(isNamedAttributeDefinition) ?? null;
	},

	async listByNames(
		namespaceId: NamespaceId,
		names: NonEmptyArray<string>,
		options?: { lock?: "key share" }
	): Promise<NamedAttributeDefinitionRow[]> {
		const query = db
			.select()
			.from(attributeDefinition)
			.where(and(eq(attributeDefinition.namespaceId, namespaceId), inArray(attributeDefinition.name, names)))
			.orderBy(...COLUMN_ORDER);
		const result = options?.lock ? await query.for(options.lock) : await query;
		return result.filter(isNamedAttributeDefinition);
	},

	async listNamed(
		namespaceId: NamespaceId,
		page: { limit: number; cursor?: AttributeListCursor }
	): Promise<NamedAttributeDefinitionRow[]> {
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

	async list(namespaceId: NamespaceId): Promise<AttributeDefinitionRow[]> {
		return db
			.select()
			.from(attributeDefinition)
			.where(eq(attributeDefinition.namespaceId, namespaceId))
			.orderBy(...COLUMN_ORDER);
	},

	async createIfMissing(namespaceId: NamespaceId, entries: NonEmptyArray<AttributeDefinitionRowInsert>): Promise<void> {
		const rows = entries.map((entry) => ({ ...entry, namespaceId })).sort(compareColumnOrder);
		await db
			.insert(attributeDefinition)
			.values(rows)
			.onConflictDoNothing({
				target: [attributeDefinition.namespaceId, attributeDefinition.type, attributeDefinition.columnNumber],
			});
	},

	/** One transaction per namespace can hold this lock. "key share" reads do not wait for it. */
	async lockFirstColumn(namespaceId: NamespaceId): Promise<void> {
		await db
			.select({ id: attributeDefinition.id })
			.from(attributeDefinition)
			.where(eq(attributeDefinition.namespaceId, namespaceId))
			.orderBy(...COLUMN_ORDER)
			.limit(1)
			.for("no key update");
	},

	async activate(
		namespaceId: NamespaceId,
		entries: NonEmptyArray<AttributeDefinitionRowInsert & { name: string }>
	): Promise<void> {
		// The rows already exist, but a single update of several rows locks them in any order,
		// which can deadlock. An insert takes them in the order listed.
		const rows = entries
			.map((entry) => ({ ...entry, namespaceId, status: "active" as const }))
			.sort(compareColumnOrder);
		await db
			.insert(attributeDefinition)
			.values(rows)
			.onConflictDoUpdate({
				target: [attributeDefinition.namespaceId, attributeDefinition.type, attributeDefinition.columnNumber],
				set: {
					name: sql`excluded.name`,
					status: sql`excluded.status`,
					createdAt: sql`CASE WHEN ${attributeDefinition.name} IS NULL THEN excluded.created_at ELSE ${attributeDefinition.createdAt} END`,
				},
			});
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

	async releaseColumnByName(namespaceId: NamespaceId, name: string): Promise<void> {
		await db
			.update(attributeDefinition)
			.set({ name: null, status: null })
			.where(and(eq(attributeDefinition.namespaceId, namespaceId), eq(attributeDefinition.name, name)));
	},
});

export type AttributeDefinitionRepository = ReturnType<typeof createAttributeDefinitionRepository>;
