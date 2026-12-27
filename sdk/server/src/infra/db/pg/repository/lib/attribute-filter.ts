import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import type { NamespaceId } from "@aikirun/types/namespace";
import { and, eq, or, type SQL } from "drizzle-orm";

import { type DefinedAttribute, getAttributeColumn } from "../../../../../lib/attribute";
import type { PgDb } from "../../provider";
import { attributeDefinition, workflowRunAttribute } from "../../schema";

export function attributesFilter(
	db: PgDb,
	namespaceId: NamespaceId,
	attributes: NonEmptyArray<DefinedAttribute>
): SQL | undefined {
	const valueFilters = attributes.map(({ type, columnNumber, value }) =>
		eq(workflowRunAttribute[getAttributeColumn(type, columnNumber)], value)
	);

	// A name can be deleted after its definition was read, and its column given to another name.
	// A definition's column never changes, so one that still has its name still has that column.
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
