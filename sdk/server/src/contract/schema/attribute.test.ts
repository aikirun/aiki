import { type } from "arktype";
import { describe, expect, test } from "vitest";

import { attributeActivateEntriesSchema } from "./attribute";

describe("attributeActivateEntriesSchema", () => {
	const longestName = "a".repeat(64);

	for (const name of ["Customer", "a", "order.line_item-2", longestName]) {
		test(`accepts the name ${name}`, () => {
			const entries = [{ name, type: "text" }];

			expect(attributeActivateEntriesSchema(entries)).toEqual(entries);
		});
	}

	for (const name of ["customer ", "customer\n", "1st", "café", `${longestName}a`]) {
		test(`rejects the name ${JSON.stringify(name)}, saying what a name can be`, () => {
			const result = attributeActivateEntriesSchema([
				{ name: "region", type: "text" },
				{ name, type: "text" },
			]);

			expect(result).toBeInstanceOf(type.errors);
			expect(String(result)).toBe(
				`value at [1].name must be 1 to 64 letters (a-z, A-Z), digits, _, - or ., starting with a letter (was ${JSON.stringify(name)})`
			);
		});
	}

	for (const repeatedType of ["text", "boolean"]) {
		test(`rejects a text attribute's name repeated as ${repeatedType}, naming it`, () => {
			const result = attributeActivateEntriesSchema([
				{ name: "customer", type: "text" },
				{ name: "region", type: "text" },
				{ name: "customer", type: repeatedType },
			]);

			expect(result).toBeInstanceOf(type.errors);
			expect(String(result)).toBe("must be a list with each name at most once (was repeating customer)");
		});
	}
});
