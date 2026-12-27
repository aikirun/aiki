export const ATTRIBUTE_TYPES = ["string", "boolean"] as const;
export type AttributeType = (typeof ATTRIBUTE_TYPES)[number];

export interface AttributeValueByType {
	string: string;
	boolean: boolean;
}

export type Attribute = {
	[Type in AttributeType]: { name: string; type: Type; value: AttributeValueByType[Type] };
}[AttributeType];

export type AttributeValue = Attribute["value"];

export interface AttributeEntry {
	name: string;
	value?: unknown;
}

export const ATTRIBUTE_DEFINITION_STATUSES = ["active", "inactive"] as const;
export type AttributeDefinitionStatus = (typeof ATTRIBUTE_DEFINITION_STATUSES)[number];

export interface AttributeDefinition {
	name: string;
	type: AttributeType;
	status: AttributeDefinitionStatus;
	createdAt: number;
	updatedAt: number;
}
