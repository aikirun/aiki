import { propsRequiredNonNull } from "@aikirun/lib/object";
import { ATTRIBUTE_TYPES, type Attribute, type AttributeType } from "@aikirun/types/attribute";

import type { AttributeDefinitionRow, NamedAttributeDefinitionRow } from "../infra/db/types/attribute-definition";

/** Definitions store a position in these lists, so only add at the end, and never remove or reorder. */
export const ATTRIBUTE_COLUMNS = {
	string: [
		"string1",
		"string2",
		"string3",
		"string4",
		"string5",
		"string6",
		"string7",
		"string8",
		"string9",
		"string10",
	],
	boolean: ["boolean1", "boolean2", "boolean3"],
} as const satisfies Record<AttributeType, readonly string[]>;

export type AttributeColumn = (typeof ATTRIBUTE_COLUMNS)[AttributeType][number];

export const ATTRIBUTE_COLUMN_POSITIONS = ATTRIBUTE_TYPES.flatMap((type) =>
	ATTRIBUTE_COLUMNS[type].map((_, index) => ({ type, columnNumber: index + 1 }))
);

export const MAX_ATTRIBUTES_PER_REQUEST = ATTRIBUTE_COLUMN_POSITIONS.length;

export const ATTRIBUTE_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/;

export function isValidAttributeName(name: string): boolean {
	return ATTRIBUTE_NAME_PATTERN.test(name);
}

export type DefinedAttribute = Attribute & { definitionId: string; columnNumber: number };

export function getAttributeColumn<Type extends AttributeType>(
	type: Type,
	columnNumber: number
): (typeof ATTRIBUTE_COLUMNS)[Type][number] {
	const column = ATTRIBUTE_COLUMNS[type][columnNumber - 1];
	if (column === undefined) {
		throw new Error(`There is no ${type} attribute column ${columnNumber}`);
	}
	return column;
}

export function isNamedAttributeDefinition(row: AttributeDefinitionRow): row is NamedAttributeDefinitionRow {
	return propsRequiredNonNull(row, "name", "status");
}
