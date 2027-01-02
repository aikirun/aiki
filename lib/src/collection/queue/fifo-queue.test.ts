import { describe, expect, test } from "vitest";

import { createFifoQueue } from "./fifo-queue";

describe("createFifoQueue", () => {
	test("popFirst returns undefined when the queue is empty", () => {
		const queue = createFifoQueue<string>();
		expect(queue.popFirst()).toBeUndefined();
	});

	test("values come out in the order they were pushed", () => {
		const queue = createFifoQueue<string>();
		queue.push("apple");
		queue.push("banana");
		expect(queue.popFirst()).toBe("apple");

		queue.push("cherry");
		expect(queue.popFirst()).toBe("banana");
		expect(queue.popFirst()).toBe("cherry");
		expect(queue.popFirst()).toBeUndefined();
	});

	test("a queue that was emptied takes new values", () => {
		const queue = createFifoQueue<string>();
		queue.push("apple");
		queue.popFirst();

		queue.push("banana");
		expect(queue.popFirst()).toBe("banana");
	});
});
