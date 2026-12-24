import { type } from "arktype";

const ATTRIBUTE_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/;

export const attributeTypeSchema = type("'text' | 'boolean'");

export const attributeDefinitionStatusSchema = type("'active' | 'inactive'");

const attributeNameSchema = type(ATTRIBUTE_NAME_PATTERN).describe(
	"1 to 64 letters (a-z, A-Z), digits, _, - or ., starting with a letter"
);

export const attributeActivateEntriesSchema = type({ name: attributeNameSchema, type: attributeTypeSchema })
	.array()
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

export const attributeListCursorSchema = type({ name: "string > 0" });

export const attributeDefinitionSchema = type({
	name: "string > 0",
	type: attributeTypeSchema,
	status: attributeDefinitionStatusSchema,
	createdAt: "number > 0",
	updatedAt: "number > 0",
});
