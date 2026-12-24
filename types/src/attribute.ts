export const ATTRIBUTE_TYPES = ["text", "boolean"] as const;
export type AttributeType = (typeof ATTRIBUTE_TYPES)[number];

export const ATTRIBUTE_DEFINITION_STATUSES = ["active", "inactive"] as const;
export type AttributeDefinitionStatus = (typeof ATTRIBUTE_DEFINITION_STATUSES)[number];

export interface AttributeDefinition {
	name: string;
	type: AttributeType;
	status: AttributeDefinitionStatus;
	createdAt: number;
	updatedAt: number;
}
