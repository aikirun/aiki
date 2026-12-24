import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import type { NamespaceId } from "@aikirun/types/namespace";
import { and, eq, inArray, sql } from "drizzle-orm";

import type { PgDb } from "../provider";
import { attributeDefinition, workflowRunAttribute } from "../schema";

export type WorkflowRunAttributeRow = typeof workflowRunAttribute.$inferSelect;
export type WorkflowRunAttributeRowInsert = Omit<
	typeof workflowRunAttribute.$inferInsert,
	"namespaceId" | "workflowRunId"
>;
export type WorkflowRunAttributeWithName = Pick<WorkflowRunAttributeRow, "type" | "textValue" | "booleanValue"> & {
	name: string;
};

export const createWorkflowRunAttributeRepository = (db: PgDb) => ({
	async listByWorkflowRunId(namespaceId: NamespaceId, workflowRunId: string): Promise<WorkflowRunAttributeWithName[]> {
		return db
			.select({
				name: attributeDefinition.name,
				type: workflowRunAttribute.type,
				textValue: workflowRunAttribute.textValue,
				booleanValue: workflowRunAttribute.booleanValue,
			})
			.from(workflowRunAttribute)
			.innerJoin(attributeDefinition, eq(attributeDefinition.id, workflowRunAttribute.attributeDefinitionId))
			.where(
				and(eq(workflowRunAttribute.namespaceId, namespaceId), eq(workflowRunAttribute.workflowRunId, workflowRunId))
			)
			.orderBy(attributeDefinition.name);
	},

	async existsByDefinitionId(namespaceId: NamespaceId, attributeDefinitionId: string): Promise<boolean> {
		const result = await db
			.select({ workflowRunId: workflowRunAttribute.workflowRunId })
			.from(workflowRunAttribute)
			.where(
				and(
					eq(workflowRunAttribute.namespaceId, namespaceId),
					eq(workflowRunAttribute.attributeDefinitionId, attributeDefinitionId)
				)
			)
			.limit(1);
		return result.length > 0;
	},

	async upsert(
		namespaceId: NamespaceId,
		params: { workflowRunId: string; entries: NonEmptyArray<WorkflowRunAttributeRowInsert> }
	): Promise<void> {
		const { workflowRunId, entries } = params;
		// Sorted by definition id, so that two transactions setting the same attributes on a run
		// cannot each wait for the other.
		const rows = entries
			.map((entry) => ({ ...entry, namespaceId, workflowRunId }))
			.sort((a, b) => (a.attributeDefinitionId < b.attributeDefinitionId ? -1 : 1));
		await db
			.insert(workflowRunAttribute)
			.values(rows)
			.onConflictDoUpdate({
				target: [workflowRunAttribute.workflowRunId, workflowRunAttribute.attributeDefinitionId],
				set: { textValue: sql`excluded.text_value`, booleanValue: sql`excluded.boolean_value` },
			});
	},

	async deleteByDefinitionIds(
		namespaceId: NamespaceId,
		filter: { workflowRunId: string; attributeDefinitionIds: NonEmptyArray<string> }
	): Promise<void> {
		const { workflowRunId, attributeDefinitionIds } = filter;
		// Locks the rows in definition id order, as upsert does, so that a transaction setting a run's
		// attributes and one deleting them cannot each wait for the other.
		const lockedDefinitionIds = db
			.select({ attributeDefinitionId: workflowRunAttribute.attributeDefinitionId })
			.from(workflowRunAttribute)
			.where(
				and(
					eq(workflowRunAttribute.namespaceId, namespaceId),
					eq(workflowRunAttribute.workflowRunId, workflowRunId),
					inArray(workflowRunAttribute.attributeDefinitionId, attributeDefinitionIds)
				)
			)
			.orderBy(workflowRunAttribute.attributeDefinitionId)
			.for("update");
		await db
			.delete(workflowRunAttribute)
			.where(
				and(
					eq(workflowRunAttribute.namespaceId, namespaceId),
					eq(workflowRunAttribute.workflowRunId, workflowRunId),
					inArray(workflowRunAttribute.attributeDefinitionId, lockedDefinitionIds)
				)
			);
	},
});

export type WorkflowRunAttributeRepository = ReturnType<typeof createWorkflowRunAttributeRepository>;
