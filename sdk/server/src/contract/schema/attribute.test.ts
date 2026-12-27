import { type } from "arktype";
import { describe, expect, test } from "vitest";

import { attributeActivateEntriesSchema, attributeEntriesSchema, attributeNamesSchema } from "./attribute";

describe("attributeActivateEntriesSchema", () => {
	const longestName = "a".repeat(64);

	for (const name of ["Customer", "a", "order.line_item-2", longestName]) {
		test(`accepts the name ${name}`, () => {
			const entries = [{ name, type: "string" }];

			expect(attributeActivateEntriesSchema(entries)).toEqual(entries);
		});
	}

	for (const name of ["customer ", "customer\n", "1st", "café", `${longestName}a`]) {
		test(`rejects the name ${JSON.stringify(name)}, saying what a name can be`, () => {
			const result = attributeActivateEntriesSchema([
				{ name: "region", type: "string" },
				{ name, type: "string" },
			]);

			expect(result).toBeInstanceOf(type.errors);
			expect(String(result)).toBe(
				`value at [1].name must be 1 to 64 letters (a-z, A-Z), digits, _, - or ., starting with a letter (was ${JSON.stringify(name)})`
			);
		});
	}

	for (const repeatedType of ["string", "boolean"]) {
		test(`rejects a string attribute's name repeated as ${repeatedType}, naming it`, () => {
			const result = attributeActivateEntriesSchema([
				{ name: "customer", type: "string" },
				{ name: "region", type: "string" },
				{ name: "customer", type: repeatedType },
			]);

			expect(result).toBeInstanceOf(type.errors);
			expect(String(result)).toBe("must be a list with each name at most once (was repeating customer)");
		});
	}

	test("accepts 13 names and rejects 14", () => {
		const entries = Array.from({ length: 13 }, (_, index) => ({ name: `label-${index}`, type: "string" }));

		expect(attributeActivateEntriesSchema(entries)).toEqual(entries);
		expect(attributeActivateEntriesSchema([...entries, { name: "label-13", type: "string" }])).toBeInstanceOf(
			type.errors
		);
	});
});

describe("attributeEntriesSchema", () => {
	test("accepts a value of any type, and a missing one, so that the service can say why it is rejected", () => {
		const entries = [
			{ name: "customer", value: null },
			{ name: "region", value: 5 },
			{ name: "channel", value: { id: "abc" } },
			{ name: "reviewed" },
		];

		expect(attributeEntriesSchema(entries)).toEqual(entries);
	});
});

describe("attributeNamesSchema", () => {
	test("accepts 13 names and rejects 14", () => {
		const names = Array.from({ length: 13 }, (_, index) => `label-${index}`);

		expect(attributeNamesSchema(names)).toEqual(names);
		expect(attributeNamesSchema([...names, "label-13"])).toBeInstanceOf(type.errors);
	});
});
