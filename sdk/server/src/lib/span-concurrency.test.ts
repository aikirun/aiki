import { createBinaryLatch } from "@aikirun/lib/async";
import { noopLogger } from "@aikirun/lib/logger";
import { describe, expect, test } from "vitest";

import { runConcurrentlyInSpans } from "./span-concurrency";
import { createDaemonContext } from "../middleware/context";

const context = (signal = new AbortController().signal) =>
	createDaemonContext({ name: "test", logger: noopLogger, signal });

describe("runConcurrentlyInSpans", () => {
	test("hands each item a context with a span of its own", async () => {
		const parentContext = context();
		const itemSpanIds: string[] = [];

		await runConcurrentlyInSpans(parentContext, [1, 2], async (_item, spanCtx) => {
			itemSpanIds.push(spanCtx.spanId);
		});

		expect(new Set([parentContext.spanId, ...itemSpanIds]).size).toBe(3);
	});

	test("runs every item, then rejects with the first error", async () => {
		const startedItems: number[] = [];

		await expect(
			runConcurrentlyInSpans(
				context(),
				[1, 2, 3],
				async (item) => {
					startedItems.push(item);
					if (item > 1) {
						throw new Error(`boom ${item}`);
					}
				},
				{ concurrency: 1 }
			)
		).rejects.toThrow("boom 2");

		expect(startedItems).toEqual([1, 2, 3]);
	});

	test("rejects even when the first error is null", async () => {
		await expect(runConcurrentlyInSpans(context(), [1], () => Promise.reject(null))).rejects.toBeNull();
	});

	test("stops at the first failure when failFast is set", async () => {
		const startedItems: number[] = [];

		await expect(
			runConcurrentlyInSpans(
				context(),
				[1, 2, 3],
				async (item) => {
					startedItems.push(item);
					throw new Error(`boom ${item}`);
				},
				{ concurrency: 1, failFast: true }
			)
		).rejects.toThrow("boom 1");

		expect(startedItems).toEqual([1]);
	});

	test("stops taking new items once the context is aborted", async () => {
		const abortController = new AbortController();
		const itemStarted = createBinaryLatch();
		const releaseItem = createBinaryLatch();
		const startedItems: number[] = [];

		const run = runConcurrentlyInSpans(
			context(abortController.signal),
			[1, 2, 3],
			async (item) => {
				startedItems.push(item);
				itemStarted.signal();
				await releaseItem.wait();
			},
			{ concurrency: 1 }
		);

		await itemStarted.wait();
		abortController.abort();
		releaseItem.signal();
		await run;

		expect(startedItems).toEqual([1]);
	});
});
