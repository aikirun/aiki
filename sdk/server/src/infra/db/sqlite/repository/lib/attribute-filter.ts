import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import type { NamespaceId } from "@aikirun/types/namespace";
import { and, eq, or, type SQL, sql } from "drizzle-orm";

import { type DefinedAttribute, getAttributeColumn } from "../../../../../lib/attribute";
import type { SqliteDb } from "../../provider";
import { attributeDefinition, workflowRunAttribute } from "../../schema";

export function attributesFilter(
	db: SqliteDb,
	namespaceId: NamespaceId,
	attributes: NonEmptyArray<DefinedAttribute>
): SQL | undefined {
	const hasStringAttribute = attributes.some(({ type }) => type === "string");
	const valueFilters = attributes.map(({ type, columnNumber, value }) => {
		const column = workflowRunAttribute[getAttributeColumn(type, columnNumber)];
		// SQLite cannot tell that a boolean matches far more runs than a string does. The + keeps
		// it from using the boolean's index, so it starts from a string's.
		return type === "boolean" && hasStringAttribute ? sql`+${column} = ${sql.param(value, column)}` : eq(column, value);
	});

	const unchangedDefinitionCount = db.$count(
		attributeDefinition,
		and(
			eq(attributeDefinition.namespaceId, namespaceId),
			or(
				...attributes.map(({ definitionId, name }) =>
					and(eq(attributeDefinition.id, definitionId), eq(attributeDefinition.name, name))
				)
			)
		)
	);

	return and(
		eq(workflowRunAttribute.namespaceId, namespaceId),
		...valueFilters,
		eq(unchangedDefinitionCount, attributes.length)
	);
}
