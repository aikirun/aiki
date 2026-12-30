import { describe, expect, test } from "vitest";

import { takePage } from "./page";

const getCursor = (row: { id: string }) => ({ id: row.id });

describe("takePage", () => {
	test("returns every row and no cursor when no more rows than the limit came back", () => {
		expect(takePage([{ id: "run-1" }, { id: "run-2" }], 2, getCursor)).toEqual({
			pageRows: [{ id: "run-1" }, { id: "run-2" }],
			nextCursor: undefined,
		});
	});

	test("drops the extra row and takes the cursor from the last row kept", () => {
		expect(takePage([{ id: "run-1" }, { id: "run-2" }, { id: "run-3" }], 2, getCursor)).toEqual({
			pageRows: [{ id: "run-1" }, { id: "run-2" }],
			nextCursor: { id: "run-2" },
		});
	});
});
