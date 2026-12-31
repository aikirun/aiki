import { describe, expect, test } from "vitest";

import { getActiveRunSearch } from "./active-run-search";

describe("getActiveRunSearch", () => {
	const noFields = { id: "", hasAttribute: false, scheduleId: "", workflowName: "", referenceId: "" };
	const allFields = {
		id: "run-1",
		hasAttribute: true,
		scheduleId: "schedule-1",
		workflowName: "checkout",
		referenceId: "order-1",
	};

	for (const [title, fields, search] of [
		["the run id over every other field", allFields, "id"],
		["the attribute over a schedule and a workflow", { ...allFields, id: "" }, "attribute"],
		["the schedule over a workflow", { ...allFields, id: "", hasAttribute: false }, "schedule"],
		[
			"the reference id when its workflow is given",
			{ ...noFields, workflowName: "checkout", referenceId: "order-1" },
			"reference",
		],
		["the workflow when there is no reference id", { ...noFields, workflowName: "checkout" }, "workflow"],
		["nothing by a reference id without a workflow", { ...noFields, referenceId: "order-1" }, undefined],
	] as const) {
		test(`searches by ${title}`, () => {
			expect(getActiveRunSearch(fields)).toBe(search);
		});
	}
});
