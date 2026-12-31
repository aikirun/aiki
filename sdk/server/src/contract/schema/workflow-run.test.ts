import { type } from "arktype";
import { describe, expect, test } from "vitest";

import { claimReadyRequestSchema, workflowRunListFiltersSchema } from "./workflow-run";

describe("workflowRunListFiltersSchema", () => {
	const attribute = { name: "customer", value: "abc" };
	const workflow = { name: "checkout", source: "user", versionId: "v1" };
	const referencedWorkflow = { ...workflow, referenceId: "order-1" };

	for (const filters of [
		{},
		{ status: "running" },
		{ id: "run-1" },
		{ workflow: referencedWorkflow },
		{ workflow },
		{ workflow, status: "running" },
		{ scheduleId: "schedule-1" },
		{ scheduleId: "schedule-1", status: "running" },
		{ attribute },
		{ attribute, status: "completed" },
		{ attribute, status: "failed" },
		{ attribute, status: "cancelled" },
	]) {
		test(`accepts ${JSON.stringify(filters)}`, () => {
			expect(workflowRunListFiltersSchema(filters)).toEqual(filters);
		});
	}

	for (const filters of [
		{ id: "run-1", status: "running" },
		{ id: "run-1", workflow },
		{ id: "run-1", scheduleId: "schedule-1" },
		{ id: "run-1", attribute },
		{ workflow: referencedWorkflow, status: "running" },
		{ workflow: referencedWorkflow, scheduleId: "schedule-1" },
		{ workflow: referencedWorkflow, attribute },
		{ workflow, scheduleId: "schedule-1" },
		{ workflow, attribute },
		{ scheduleId: "schedule-1", attribute },
		{ attribute, status: "stalled" },
	]) {
		test(`rejects ${JSON.stringify(filters)}`, () => {
			const result = workflowRunListFiltersSchema(filters);

			expect(result).toBeInstanceOf(type.errors);
			expect(String(result)).toBe(
				"filters must be an id, a workflow with a referenceId, or a status with at most one of workflow, scheduleId and attribute. The status given with an attribute must be completed, failed or cancelled"
			);
		});
	}
});

describe("claimReadyRequestSchema", () => {
	const buildRequest = (workflowCount: number, poolCount: number) => ({
		workflows: Array.from({ length: workflowCount }, (_, index) => ({
			source: "user",
			name: `workflow-${index}`,
			versionId: "v1",
		})),
		pools: poolCount === 0 ? undefined : Array.from({ length: poolCount }, (_, index) => `pool-${index}`),
		limit: 1,
	});

	for (const [workflowCount, poolCount] of [
		[50, 0],
		[10, 5],
	] as const) {
		test(`accepts ${workflowCount} workflows with ${poolCount} pools`, () => {
			const request = buildRequest(workflowCount, poolCount);

			expect(claimReadyRequestSchema(request)).toEqual(request);
		});
	}

	for (const [workflowCount, poolCount] of [
		[51, 0],
		[17, 3],
	] as const) {
		test(`rejects ${workflowCount} workflows with ${poolCount} pools, saying how many queues that makes`, () => {
			const result = claimReadyRequestSchema(buildRequest(workflowCount, poolCount));

			expect(result).toBeInstanceOf(type.errors);
			expect(String(result)).toBe("must be at most 50 queues, one per workflow and pool (was 51)");
		});
	}
});
