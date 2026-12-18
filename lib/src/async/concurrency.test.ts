import { describe, expect, test } from "vitest";

import { runConcurrently } from "./concurrency";
import { createBinaryLatch } from "./latch";

const gatedItem = (name: string) => ({ name, started: createBinaryLatch(), release: createBinaryLatch() });

describe("runConcurrently", () => {
	test("holds an item back until a running one finishes", async () => {
		const first = gatedItem("first");
		const second = gatedItem("second");
		const third = gatedItem("third");
		const startedNames: string[] = [];

		const run = runConcurrently(
			[first, second, third],
			async (item) => {
				startedNames.push(item.name);
				item.started.signal();
				await item.release.wait();
			},
			{ concurrency: 2, onError: () => {} }
		);

		await second.started.wait();
		expect(startedNames).toEqual(["first", "second"]);

		first.release.signal();
		await third.started.wait();
		expect(startedNames).toEqual(["first", "second", "third"]);

		second.release.signal();
		third.release.signal();
		await run;
	});

	test("stops taking new items once the signal is aborted", async () => {
		const abortController = new AbortController();
		const itemStarted = createBinaryLatch();
		const releaseItem = createBinaryLatch();
		const startedItems: number[] = [];

		const run = runConcurrently(
			[1, 2, 3],
			async (item) => {
				startedItems.push(item);
				itemStarted.signal();
				await releaseItem.wait();
			},
			{ concurrency: 1, signal: abortController.signal, onError: () => {} }
		);

		await itemStarted.wait();
		abortController.abort();
		releaseItem.signal();
		await run;

		expect(startedItems).toEqual([1]);
	});

	test("consumes a lazy iterable", async () => {
		function* countUpToThree() {
			yield 1;
			yield 2;
			yield 3;
		}
		const startedItems: number[] = [];

		await runConcurrently(
			countUpToThree(),
			async (item) => {
				startedItems.push(item);
			},
			{ onError: () => {} }
		);

		expect(startedItems.sort((left, right) => left - right)).toEqual([1, 2, 3]);
	});

	test("runs every item and hands each failure to onError", async () => {
		const boom = new Error("boom");
		const startedItems: number[] = [];
		const failures: Array<{ err: unknown; item: number }> = [];

		await runConcurrently(
			[1, 2, 3],
			async (item) => {
				startedItems.push(item);
				if (item === 2) {
					throw boom;
				}
			},
			{ concurrency: 1, onError: (err, item) => failures.push({ err, item }) }
		);

		expect(startedItems).toEqual([1, 2, 3]);
		expect(failures).toEqual([{ err: boom, item: 2 }]);
	});

	test("stops at the first failure when failFast is set", async () => {
		const startedItems: number[] = [];
		const failedItems: number[] = [];

		await runConcurrently(
			[1, 2, 3],
			async (item) => {
				startedItems.push(item);
				throw new Error(`boom ${item}`);
			},
			{ concurrency: 1, failFast: true, onError: (_err, item) => failedItems.push(item) }
		);

		expect(startedItems).toEqual([1]);
		expect(failedItems).toEqual([1]);
	});
});
