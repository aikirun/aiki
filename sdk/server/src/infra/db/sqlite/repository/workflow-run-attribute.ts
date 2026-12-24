import { and, eq, inArray, sql } from "drizzle-orm";

import type { WorkflowRunAttributeRepository } from "../../types/workflow-run-attribute";
import type { SqliteDb } from "../provider";
import { attributeDefinition, workflowRunAttribute } from "../schema";

export const createWorkflowRunAttributeRepository = (db: SqliteDb): WorkflowRunAttributeRepository => ({
	async listByWorkflowRunId(namespaceId, workflowRunId) {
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

	async existsByDefinitionId(namespaceId, attributeDefinitionId) {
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

	async upsert(namespaceId, { workflowRunId, entries }) {
		await db
			.insert(workflowRunAttribute)
			.values(entries.map((entry) => ({ ...entry, namespaceId, workflowRunId })))
			.onConflictDoUpdate({
				target: [workflowRunAttribute.workflowRunId, workflowRunAttribute.attributeDefinitionId],
				set: { textValue: sql`excluded.text_value`, booleanValue: sql`excluded.boolean_value` },
			});
	},

	async deleteByDefinitionIds(namespaceId, { workflowRunId, attributeDefinitionIds }) {
		await db
			.delete(workflowRunAttribute)
			.where(
				and(
					eq(workflowRunAttribute.namespaceId, namespaceId),
					eq(workflowRunAttribute.workflowRunId, workflowRunId),
					inArray(workflowRunAttribute.attributeDefinitionId, attributeDefinitionIds)
				)
			);
	},
});
