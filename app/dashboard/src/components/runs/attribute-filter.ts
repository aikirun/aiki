import type { AttributeEntry, AttributeType, AttributeValue } from "@aikirun/types/attribute";

export interface AttributeFilterField {
	name: string;
	type: AttributeType;
	/** Undefined until the user gives one, and the field filters nothing until then. */
	value: AttributeValue | undefined;
	/** An off field keeps its value but filters nothing. */
	isOff: boolean;
}

export function toAttributeEntries(fields: AttributeFilterField[]): AttributeEntry[] {
	const entries: AttributeEntry[] = [];
	for (const { name, value, isOff } of fields) {
		if (value !== undefined && !isOff) entries.push({ name, value });
	}
	return entries;
}

/** The search parameters keep the fields that are off too, so that a reload or a shared link has them. */
export function parseAttributeParams(searchParams: URLSearchParams): AttributeFilterField[] {
	const param = searchParams.get("attributes");
	if (!param) return [];

	let parsed: unknown;
	try {
		parsed = JSON.parse(param);
	} catch {
		return [];
	}
	if (typeof parsed !== "object" || parsed === null) return [];

	const offNames = new Set(searchParams.get("attributesOff")?.split(","));
	const fields: AttributeFilterField[] = [];
	for (const [name, value] of Object.entries(parsed)) {
		const isOff = offNames.has(name);
		if (typeof value === "string") {
			fields.push({ name, type: "string", value, isOff });
		} else if (typeof value === "boolean") {
			fields.push({ name, type: "boolean", value, isOff });
		}
	}
	return fields;
}

export function toAttributeParams(fields: AttributeFilterField[]) {
	const entries: AttributeEntry[] = [];
	const offNames: string[] = [];
	for (const { name, value, isOff } of fields) {
		if (value === undefined) continue;
		entries.push({ name, value });
		if (isOff) offNames.push(name);
	}
	return { attributes: toAttributesParam(entries), attributesOff: offNames.join(",") };
}

export function toAttributesParam(entries: AttributeEntry[]): string {
	if (entries.length === 0) return "";
	return JSON.stringify(Object.fromEntries(entries.map(({ name, value }) => [name, value])));
}
