import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { TerminalWorkflowRunStatus } from "@aikirun/types/workflow/run";
import { and, eq, getTableColumns, isNotNull } from "drizzle-orm";

import type { NamedAttributeDefinitionRow } from "./attribute-definition-repository";
import { type AttributeColumn, isNamedAttributeDefinition } from "../../../../lib/attribute";
import type { PgDb } from "../provider";
import { attributeDefinition, workflowRunAttribute } from "../schema";

type WorkflowRunAttributeRow = typeof workflowRunAttribute.$inferSelect;
export type WorkflowRunAttributeValues = Pick<WorkflowRunAttributeRow, AttributeColumn>;

const {
	workflowRunId: _workflowRunId,
	namespaceId: _namespaceId,
	terminalWorkflowRunStatus: _terminalWorkflowRunStatus,
	...valueColumns
} = getTableColumns(workflowRunAttribute);

export const createWorkflowRunAttributeRepository = (db: PgDb) => ({
	async getWithDefinitions(
		namespaceId: NamespaceId,
		workflowRunId: string
	): Promise<{ values: WorkflowRunAttributeValues; definitions: NamedAttributeDefinitionRow[] } | null> {
		// One statement, because between two a column could be given to another name.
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

	async isColumnInUse(namespaceId: NamespaceId, column: AttributeColumn): Promise<boolean> {
		const result = await db
			.select({ workflowRunId: workflowRunAttribute.workflowRunId })
			.from(workflowRunAttribute)
			.where(and(eq(workflowRunAttribute.namespaceId, namespaceId), isNotNull(workflowRunAttribute[column])))
			.limit(1);
		return result.length > 0;
	},

	async upsert(
		namespaceId: NamespaceId,
		params: {
			workflowRunId: string;
			terminalWorkflowRunStatus?: TerminalWorkflowRunStatus;
			values: Partial<WorkflowRunAttributeValues>;
		}
	): Promise<void> {
		const { workflowRunId, terminalWorkflowRunStatus, values } = params;
		await db
			.insert(workflowRunAttribute)
			.values({ ...values, workflowRunId, namespaceId, terminalWorkflowRunStatus })
			.onConflictDoUpdate({
				target: workflowRunAttribute.workflowRunId,
				set: { ...values, terminalWorkflowRunStatus },
			});
	},

	async clearColumns(
		namespaceId: NamespaceId,
		params: { workflowRunId: string; columns: NonEmptyArray<AttributeColumn> }
	): Promise<void> {
		const { workflowRunId, columns } = params;
		await db
			.update(workflowRunAttribute)
			.set(Object.fromEntries(columns.map((column) => [column, null])))
			.where(
				and(eq(workflowRunAttribute.namespaceId, namespaceId), eq(workflowRunAttribute.workflowRunId, workflowRunId))
			);
	},
});

export type WorkflowRunAttributeRepository = ReturnType<typeof createWorkflowRunAttributeRepository>;
