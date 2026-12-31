import type { AttributeType, AttributeValue } from "@aikirun/types/attribute";

export interface AttributeFilterField {
	name: string;
	type: AttributeType;
	/** Undefined until the user gives one, and the field filters nothing until then. */
	value: AttributeValue | undefined;
}

export function parseAttributeParam(param: string | null): AttributeFilterField | undefined {
	if (!param) return undefined;

	let parsed: unknown;
	try {
		parsed = JSON.parse(param);
	} catch {
		return undefined;
	}
	if (typeof parsed !== "object" || parsed === null || !("name" in parsed)) return undefined;

	const { name } = parsed;
	if (typeof name !== "string") return undefined;
	if (!("value" in parsed)) return { name, type: "string", value: undefined };

	const { value } = parsed;
	if (typeof value === "string") return { name, type: "string", value };
	if (typeof value === "boolean") return { name, type: "boolean", value };
	return undefined;
}

export function toAttributeParam({ name, value }: Pick<AttributeFilterField, "name" | "value">): string {
	return JSON.stringify({ name, value });
}
