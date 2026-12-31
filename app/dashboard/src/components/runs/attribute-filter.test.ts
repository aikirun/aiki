import { describe, expect, test } from "vitest";

import { type AttributeFilterField, parseAttributeParam, toAttributeParam } from "./attribute-filter";

describe("attribute search parameter", () => {
	const fields: AttributeFilterField[] = [
		{ name: "customer", type: "string", value: "true" },
		{ name: "region", type: "string", value: 'eu = "west" & more' },
		{ name: "channel", type: "string", value: "" },
		{ name: "reviewed", type: "boolean", value: false },
		{ name: "label", type: "string", value: undefined },
	];
	for (const field of fields) {
		test(`reads back ${field.name} = ${JSON.stringify(field.value)}`, () => {
			const searchParams = new URLSearchParams({ attribute: toAttributeParam(field) });

			expect(parseAttributeParam(new URLSearchParams(searchParams.toString()).get("attribute"))).toEqual(field);
		});
	}

	for (const param of [
		null,
		"",
		"customer",
		"null",
		"42",
		'{"value":"abc"}',
		'{"name":1,"value":"abc"}',
		'{"name":"region","value":1}',
	]) {
		test(`reads no field from ${JSON.stringify(param)}`, () => {
			expect(parseAttributeParam(param)).toBeUndefined();
		});
	}
});
