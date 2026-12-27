import { describe, expect, test } from "vitest";

import {
	type AttributeFilterField,
	parseAttributeParams,
	toAttributeEntries,
	toAttributeParams,
} from "./attribute-filter";

describe("attribute search parameters", () => {
	test("read back the fields they were written with, in order", () => {
		const fields: AttributeFilterField[] = [
			{ name: "customer", type: "string", value: "true", isOff: true },
			{ name: "region", type: "string", value: 'eu = "west" & more', isOff: false },
			{ name: "channel", type: "string", value: "", isOff: false },
			{ name: "reviewed", type: "boolean", value: false, isOff: true },
		];

		expect(parseAttributeParams(new URLSearchParams(toAttributeParams(fields)))).toEqual(fields);
	});

	test("leave out a field with no value yet", () => {
		expect(
			toAttributeParams([
				{ name: "customer", type: "string", value: undefined, isOff: true },
				{ name: "reviewed", type: "boolean", value: false, isOff: false },
			])
		).toEqual({ attributes: '{"reviewed":false}', attributesOff: "" });
	});

	test("are empty when there are no fields", () => {
		expect(toAttributeParams([])).toEqual({ attributes: "", attributesOff: "" });
	});

	for (const param of ["", "customer", "null", "42"]) {
		test(`read no fields from ${JSON.stringify(param)}`, () => {
			expect(parseAttributeParams(new URLSearchParams({ attributes: param }))).toEqual([]);
		});
	}

	test("leave out a value that is neither a string nor a boolean", () => {
		const searchParams = new URLSearchParams({ attributes: '{"customer":"abc","region":1,"channel":null}' });

		expect(parseAttributeParams(searchParams)).toEqual([
			{ name: "customer", type: "string", value: "abc", isOff: false },
		]);
	});
});

describe("attributes to filter runs by", () => {
	test("are the fields that are on and have a value", () => {
		expect(
			toAttributeEntries([
				{ name: "customer", type: "string", value: "abc", isOff: true },
				{ name: "region", type: "string", value: undefined, isOff: false },
				{ name: "reviewed", type: "boolean", value: false, isOff: false },
			])
		).toEqual([{ name: "reviewed", value: false }]);
	});
});
