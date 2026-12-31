export type RunSearch = "id" | "attribute" | "schedule" | "reference" | "workflow";

/** The server allows one search at a time, so the first of these that is filled in wins. */
export function getActiveRunSearch(fields: {
	id: string;
	hasAttribute: boolean;
	scheduleId: string;
	workflowName: string;
	referenceId: string;
}): RunSearch | undefined {
	if (fields.id) return "id";
	if (fields.hasAttribute) return "attribute";
	if (fields.scheduleId) return "schedule";
	if (fields.workflowName) return fields.referenceId ? "reference" : "workflow";
	return undefined;
}
