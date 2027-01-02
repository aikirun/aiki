import { noopLogger } from "@aikirun/lib/logger";
import { timerPriorityQueueTestSuite } from "@aikirun/testing/infra/timer";
import { describe, expect, test } from "vitest";

import { inMemoryTimerPriorityQueue } from "./priority-queue";

timerPriorityQueueTestSuite({ describe, test, expect }, async (fn) => {
	const abortController = new AbortController();
	try {
		const createTimerPriorityQueue = inMemoryTimerPriorityQueue();
		await fn((name) => createTimerPriorityQueue({ name, logger: noopLogger, signal: abortController.signal }));
	} finally {
		abortController.abort();
	}
});

describe("inMemoryTimerPriorityQueue clear", () => {
	test("clear drops the timers of every queue", async () => {
		const createTimerPriorityQueue = inMemoryTimerPriorityQueue();
		const runsQueue = createTimerPriorityQueue({ name: "runs", logger: noopLogger });
		const schedulesQueue = createTimerPriorityQueue({ name: "schedules", logger: noopLogger });
		await runsQueue.add({ timers: [{ type: "sleep", id: "timer-a", rank: 10 }], overdueRank: 0 });
		await schedulesQueue.add({ timers: [{ type: "recurring", id: "timer-b", rank: 10 }], overdueRank: 0 });

		createTimerPriorityQueue.clear();

		expect(await runsQueue.popDue({ maxRank: Number.MAX_SAFE_INTEGER, limit: 10 })).toEqual([]);
		expect(await schedulesQueue.popDue({ maxRank: Number.MAX_SAFE_INTEGER, limit: 10 })).toEqual([]);
	});

	test("clear leaves no pending wake for a later waiter", async () => {
		const createTimerPriorityQueue = inMemoryTimerPriorityQueue();
		const queue = createTimerPriorityQueue({ name: "runs", logger: noopLogger });
		await queue.add({ timers: [{ type: "sleep", id: "timer-a", rank: 10 }], overdueRank: 0 });

		createTimerPriorityQueue.clear();

		const waiter = queue.createWaiter();
		expect(await waiter.wait(0.05)).toBeNull();
		await waiter.close();
	});
});
