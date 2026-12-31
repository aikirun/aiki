import { type } from "arktype";

import { ATTRIBUTE_NAME_PATTERN, MAX_ATTRIBUTES_PER_REQUEST } from "../../lib/attribute";

export const attributeTypeSchema = type("'string' | 'boolean'");

export const attributeDefinitionStatusSchema = type("'active' | 'inactive'");

const attributeNameSchema = type(ATTRIBUTE_NAME_PATTERN).describe(
	"1 to 64 letters (a-z, A-Z), digits, _, - or ., starting with a letter"
);

export const attributeActivateEntriesSchema = type({ name: attributeNameSchema, type: attributeTypeSchema })
	.array()
	.atMostLength(MAX_ATTRIBUTES_PER_REQUEST)
	.narrow((entries, context) => {
		const seenNames = new Set<string>();
		const repeatedNames = new Set<string>();
		for (const { name } of entries) {
			if (seenNames.has(name)) {
				repeatedNames.add(name);
			}
			seenNames.add(name);
		}
		if (repeatedNames.size === 0) {
			return true;
		}
		return context.reject({
			expected: "a list with each name at most once",
			actual: `repeating ${Array.from(repeatedNames).join(", ")}`,
		});
	});

export const attributeEntrySchema = type({ name: "string", "value?": "unknown" });

export const attributeEntriesSchema = attributeEntrySchema.array();

export const attributeNamesSchema = type("string").array().atMostLength(MAX_ATTRIBUTES_PER_REQUEST);

export const attributeSchema = type({ name: "string > 0", type: "'string'", value: "string" }).or({
	name: "string > 0",
	type: "'boolean'",
	value: "boolean",
});

export const attributeListCursorSchema = type({ name: "string > 0" });

export const attributeDefinitionSchema = type({
	name: "string > 0",
	type: attributeTypeSchema,
	status: attributeDefinitionStatusSchema,
	createdAt: "number > 0",
	updatedAt: "number > 0",
});
