import { type } from "arktype";
import { describe, expect, test } from "vitest";

import { claimReadyRequestSchema } from "./workflow-run";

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
