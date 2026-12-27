import type { AttributeDefinitionStatus } from "@aikirun/types/attribute";

export const ATTRIBUTE_STATUS_CONFIG: Record<AttributeDefinitionStatus, { label: string; color: string }> = {
	active: { label: "Active", color: "var(--accent-green)" },
	inactive: { label: "Inactive", color: "var(--accent-gray)" },
};
