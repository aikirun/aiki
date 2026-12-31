import { and, eq, getTableColumns, isNotNull } from "drizzle-orm";

import { isNamedAttributeDefinition } from "../../../../lib/attribute";
import type { WorkflowRunAttributeRepository } from "../../types/workflow-run-attribute";
import type { SqliteDb } from "../provider";
import { attributeDefinition, workflowRunAttribute } from "../schema";

const {
	workflowRunId: _workflowRunId,
	namespaceId: _namespaceId,
	terminalWorkflowRunStatus: _terminalWorkflowRunStatus,
	...valueColumns
} = getTableColumns(workflowRunAttribute);

export const createWorkflowRunAttributeRepository = (db: SqliteDb): WorkflowRunAttributeRepository => ({
	async getWithDefinitions(namespaceId, workflowRunId) {
		const rows = await db
			.select({ values: valueColumns, definition: attributeDefinition })
			.from(workflowRunAttribute)
			.innerJoin(attributeDefinition, eq(attributeDefinition.namespaceId, workflowRunAttribute.namespaceId))
			.where(
				and(
					eq(workflowRunAttribute.namespaceId, namespaceId),
					eq(workflowRunAttribute.workflowRunId, workflowRunId),
					isNotNull(attributeDefinition.name)
				)
			)
			.orderBy(attributeDefinition.name);

		const values = rows[0]?.values;
		if (!values) {
			return null;
		}
		return { values, definitions: rows.map(({ definition }) => definition).filter(isNamedAttributeDefinition) };
	},

	async isColumnInUse(namespaceId, column) {
		const result = await db
			.select({ workflowRunId: workflowRunAttribute.workflowRunId })
			.from(workflowRunAttribute)
			.where(and(eq(workflowRunAttribute.namespaceId, namespaceId), isNotNull(workflowRunAttribute[column])))
			.limit(1);
		return result.length > 0;
	},

	async upsert(namespaceId, { workflowRunId, terminalWorkflowRunStatus, values }) {
		await db
			.insert(workflowRunAttribute)
			.values({ ...values, workflowRunId, namespaceId, terminalWorkflowRunStatus })
			.onConflictDoUpdate({
				target: workflowRunAttribute.workflowRunId,
				set: { ...values, terminalWorkflowRunStatus },
			});
	},

	async clearColumns(namespaceId, { workflowRunId, columns }) {
		await db
			.update(workflowRunAttribute)
			.set(Object.fromEntries(columns.map((column) => [column, null])))
			.where(
				and(eq(workflowRunAttribute.namespaceId, namespaceId), eq(workflowRunAttribute.workflowRunId, workflowRunId))
			);
	},
});
