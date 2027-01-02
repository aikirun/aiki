import { MAX_TIMER_DELAY_MS } from "@aikirun/lib/async/delay";
import type { TimerPriorityQueue, TimerPriorityQueueWaiter } from "@aikirun/types/infra/timer";

/** The subset of a test framework's `expect(...)` result the test suite uses. */
interface Expectation {
	toEqual(expected: unknown): void;
	toBeNull(): void;
	toHaveLength(length: number): void;
}

/**
 * The test-framework functions the test suite registers its tests with.
 * The `describe`/`test`/`expect` exported by bun:test, vitest, and jest
 * all satisfy this shape.
 */
interface TestRunner {
	describe(name: string, body: () => void): void;
	test(name: string, body: () => Promise<void>): void;
	expect(actual: unknown): Expectation;
}

/** An overdue rank below every rank the suite adds, so no timer counts as overdue. */
const BELOW_EVERY_RANK = 0;

/**
 * Provides queues to one test. Called once per test; hand `fn` a function that
 * returns the queue with the given name, and tear the queues down after `fn`
 * resolves. Every queue starts out empty. Isolation between calls is the
 * implementer's job — reuse a connection if you like, but no timers may
 * survive from one call to the next.
 */
export type WithTimerPriorityQueues = (
	fn: (getQueue: (name: string) => TimerPriorityQueue) => Promise<void>
) => Promise<void>;

/**
 * Registers the timer priority queue test suite against an implementation.
 * Passing the suite means Aiki's server daemons behave correctly with the
 * queue: pop ordering, rank cutoffs, waiter wake semantics including wake
 * suppression, and separate timers for each queue name. The suite does not exercise durability, reconnects, or
 * concurrent consumers — the queue is an at-least-once acceleration layer
 * and the database remains the source of truth, so those stay the
 * implementer's own testing job.
 */
export function timerPriorityQueueTestSuite(runner: TestRunner, withQueues: WithTimerPriorityQueues): void {
	const { describe, test, expect } = runner;

	function withQueue(fn: (queue: TimerPriorityQueue) => Promise<void>): Promise<void> {
		return withQueues((getQueue) => fn(getQueue("queue-a")));
	}

	describe("timer priority queue", () => {
		describe("add", () => {
			test("add reports the batch as added", () =>
				withQueue(async (queue) => {
					const result = await queue.add({
						timers: [{ type: "sleep", id: "timer-a", rank: 10 }],
						overdueRank: BELOW_EVERY_RANK,
					});
					expect(result).toEqual({ status: "added" });
				}));
		});

		describe("popDue", () => {
			test("popDue removes and returns the timers at or below the max rank, earliest first", () =>
				withQueue(async (queue) => {
					await queue.add({
						timers: [
							{ type: "sleep", id: "timer-a", rank: 10 },
							{ type: "scheduled", id: "timer-c", rank: 30 },
							{ type: "retry", id: "timer-b", rank: 20 },
						],
						overdueRank: BELOW_EVERY_RANK,
					});

					const dueTimers = await queue.popDue({ maxRank: 20, limit: 10 });

					expect(dueTimers).toEqual([
						{ type: "sleep", id: "timer-a", rank: 10 },
						{ type: "retry", id: "timer-b", rank: 20 },
					]);
					expect(await queue.peekNext()).toEqual({ rank: 30 });
				}));

			test("popDue honors the limit and leaves the remainder for the next call", () =>
				withQueue(async (queue) => {
					await queue.add({
						timers: [
							{ type: "sleep", id: "timer-a", rank: 10 },
							{ type: "scheduled", id: "timer-c", rank: 30 },
							{ type: "retry", id: "timer-b", rank: 20 },
						],
						overdueRank: BELOW_EVERY_RANK,
					});

					const firstChunk = await queue.popDue({ maxRank: 30, limit: 2 });
					const secondChunk = await queue.popDue({ maxRank: 30, limit: 2 });

					expect(firstChunk).toEqual([
						{ type: "sleep", id: "timer-a", rank: 10 },
						{ type: "retry", id: "timer-b", rank: 20 },
					]);
					expect(secondChunk).toEqual([{ type: "scheduled", id: "timer-c", rank: 30 }]);
				}));

			test("popDue returns nothing when no timer is at or below the max rank", () =>
				withQueue(async (queue) => {
					await queue.add({ timers: [{ type: "sleep", id: "timer-a", rank: 30 }], overdueRank: BELOW_EVERY_RANK });

					expect(await queue.popDue({ maxRank: 29, limit: 10 })).toEqual([]);
					expect(await queue.peekNext()).toEqual({ rank: 30 });
				}));

			test("popDue on an empty queue returns nothing", () =>
				withQueue(async (queue) => {
					expect(await queue.popDue({ maxRank: Number.MAX_SAFE_INTEGER, limit: 10 })).toEqual([]);
				}));
		});

		describe("peekNext", () => {
			test("peekNext returns the earliest entry without removing it", () =>
				withQueue(async (queue) => {
					await queue.add({
						timers: [
							{ type: "retry", id: "timer-b", rank: 20 },
							{ type: "sleep", id: "timer-a", rank: 10 },
						],
						overdueRank: BELOW_EVERY_RANK,
					});

					expect(await queue.peekNext()).toEqual({ rank: 10 });
					expect(await queue.peekNext()).toEqual({ rank: 10 });
					expect(await queue.popDue({ maxRank: 30, limit: 10 })).toHaveLength(2);
				}));

			test("peekNext is null on an empty queue", () =>
				withQueue(async (queue) => {
					expect(await queue.peekNext()).toBeNull();
				}));
		});

		describe("waiter", () => {
			async function withQueueAndWaiter(
				fn: (queue: TimerPriorityQueue, waiter: TimerPriorityQueueWaiter) => Promise<void>
			): Promise<void> {
				await withQueue(async (queue) => {
					const waiter = queue.createWaiter();
					try {
						await fn(queue, waiter);
					} finally {
						await waiter.close();
					}
				});
			}

			test("an add into an empty queue wakes the waiter with the batch's minimum rank", () =>
				withQueueAndWaiter(async (queue, waiter) => {
					await queue.add({
						timers: [
							{ type: "sleep", id: "timer-a", rank: 30 },
							{ type: "retry", id: "timer-b", rank: 15 },
						],
						overdueRank: BELOW_EVERY_RANK,
					});

					expect(await waiter.wait(0)).toEqual({ rank: 15 });
				}));

			test("an add that beats the current earliest wakes the waiter with the new minimum", () =>
				withQueueAndWaiter(async (queue, waiter) => {
					await queue.add({ timers: [{ type: "sleep", id: "timer-a", rank: 50 }], overdueRank: BELOW_EVERY_RANK });
					expect(await waiter.wait(0)).toEqual({ rank: 50 });

					await queue.add({ timers: [{ type: "retry", id: "timer-b", rank: 40 }], overdueRank: BELOW_EVERY_RANK });

					expect(await waiter.wait(0)).toEqual({ rank: 40 });
				}));

			test("an add behind the current earliest does not wake the waiter", () =>
				withQueueAndWaiter(async (queue, waiter) => {
					await queue.add({ timers: [{ type: "sleep", id: "timer-a", rank: 10 }], overdueRank: BELOW_EVERY_RANK });
					expect(await waiter.wait(0)).toEqual({ rank: 10 });

					await queue.add({ timers: [{ type: "retry", id: "timer-b", rank: 20 }], overdueRank: BELOW_EVERY_RANK });

					// Absence check: a timer behind the current earliest never needs to wake a
					// waiter, so the only correct outcome is a timeout.
					expect(await waiter.wait(0.1)).toBeNull();
					expect(await queue.popDue({ maxRank: 30, limit: 10 })).toEqual([
						{ type: "sleep", id: "timer-a", rank: 10 },
						{ type: "retry", id: "timer-b", rank: 20 },
					]);
				}));

			test("an add that ties the current earliest does not wake the waiter", () =>
				withQueueAndWaiter(async (queue, waiter) => {
					await queue.add({ timers: [{ type: "sleep", id: "timer-a", rank: 10 }], overdueRank: BELOW_EVERY_RANK });
					expect(await waiter.wait(0)).toEqual({ rank: 10 });

					await queue.add({ timers: [{ type: "retry", id: "timer-b", rank: 10 }], overdueRank: BELOW_EVERY_RANK });

					expect(await waiter.wait(0.1)).toBeNull();
				}));

			test("an add behind the current earliest wakes the waiter with the earliest's rank when the earliest is overdue", () =>
				withQueueAndWaiter(async (queue, waiter) => {
					await queue.add({ timers: [{ type: "sleep", id: "timer-a", rank: 10 }], overdueRank: BELOW_EVERY_RANK });
					expect(await waiter.wait(0)).toEqual({ rank: 10 });

					await queue.add({ timers: [{ type: "retry", id: "timer-b", rank: 20 }], overdueRank: 10 });

					expect(await waiter.wait(0)).toEqual({ rank: 10 });
				}));

			test("an add behind the current earliest does not wake the waiter when the earliest is one rank above the overdue rank", () =>
				withQueueAndWaiter(async (queue, waiter) => {
					await queue.add({ timers: [{ type: "sleep", id: "timer-a", rank: 10 }], overdueRank: BELOW_EVERY_RANK });
					expect(await waiter.wait(0)).toEqual({ rank: 10 });

					await queue.add({ timers: [{ type: "retry", id: "timer-b", rank: 20 }], overdueRank: 9 });

					expect(await waiter.wait(0.1)).toBeNull();
				}));

			test("a blocked waiter wakes on a qualifying add", () =>
				withQueueAndWaiter(async (queue, waiter) => {
					await queue.add({ timers: [{ type: "sleep", id: "timer-a", rank: 50 }], overdueRank: BELOW_EVERY_RANK });
					expect(await waiter.wait(0)).toEqual({ rank: 50 });

					const waitPromise = waiter.wait(0);
					await queue.add({ timers: [{ type: "retry", id: "timer-b", rank: 5 }], overdueRank: BELOW_EVERY_RANK });

					expect(await waitPromise).toEqual({ rank: 5 });
				}));

			test("a blocked waiter wakes on an add behind the current earliest when the earliest is overdue", () =>
				withQueueAndWaiter(async (queue, waiter) => {
					await queue.add({ timers: [{ type: "sleep", id: "timer-a", rank: 10 }], overdueRank: BELOW_EVERY_RANK });
					expect(await waiter.wait(0)).toEqual({ rank: 10 });

					const waitPromise = waiter.wait(0);
					await queue.add({ timers: [{ type: "retry", id: "timer-b", rank: 20 }], overdueRank: 10 });

					expect(await waitPromise).toEqual({ rank: 10 });
				}));

			test("close resolves a blocked wait with null", () =>
				withQueueAndWaiter(async (queue, waiter) => {
					// The first wake completes any lazy connection setup, so the second wait
					// is genuinely blocked when close arrives.
					await queue.add({ timers: [{ type: "sleep", id: "timer-a", rank: 50 }], overdueRank: BELOW_EVERY_RANK });
					expect(await waiter.wait(0)).toEqual({ rank: 50 });

					const waitPromise = waiter.wait(0);
					await waiter.close();

					expect(await waitPromise).toBeNull();
				}));

			test("a wait longer than a timer can hold does not end at once", () =>
				withQueueAndWaiter(async (_, waiter) => {
					const waitPromise = waiter.wait((2 * MAX_TIMER_DELAY_MS) / 1_000);

					// If the timer isn't capped at MAX_TIMER_DELAY_MS, it will fire after 1ms
					const stillBlocked = await Promise.race([
						waitPromise.then(() => false),
						new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 50)),
					]);

					expect(stillBlocked).toEqual(true);
				}));
		});

		describe("name", () => {
			test("queues with the same name share their timers", () =>
				withQueues(async (getQueue) => {
					await getQueue("queue-a").add({
						timers: [{ type: "sleep", id: "timer-a", rank: 10 }],
						overdueRank: BELOW_EVERY_RANK,
					});

					expect(await getQueue("queue-a").popDue({ maxRank: 10, limit: 10 })).toEqual([
						{ type: "sleep", id: "timer-a", rank: 10 },
					]);
				}));

			test("queues with different names do not share their timers", () =>
				withQueues(async (getQueue) => {
					const queueA = getQueue("queue-a");
					const queueB = getQueue("queue-b");
					await queueA.add({ timers: [{ type: "sleep", id: "timer-a", rank: 10 }], overdueRank: BELOW_EVERY_RANK });
					await queueB.add({ timers: [{ type: "retry", id: "timer-b", rank: 10 }], overdueRank: BELOW_EVERY_RANK });

					expect(await queueA.popDue({ maxRank: 10, limit: 10 })).toEqual([{ type: "sleep", id: "timer-a", rank: 10 }]);
					expect(await queueB.popDue({ maxRank: 10, limit: 10 })).toEqual([{ type: "retry", id: "timer-b", rank: 10 }]);
				}));

			test("an add does not wake a waiter on a queue with a different name", () =>
				withQueues(async (getQueue) => {
					const queueA = getQueue("queue-a");
					const waiterA = queueA.createWaiter();
					const waiterB = getQueue("queue-b").createWaiter();
					try {
						await queueA.add({ timers: [{ type: "sleep", id: "timer-a", rank: 10 }], overdueRank: BELOW_EVERY_RANK });

						expect(await waiterB.wait(0.1)).toBeNull();
						expect(await waiterA.wait(0)).toEqual({ rank: 10 });
					} finally {
						await waiterA.close();
						await waiterB.close();
					}
				}));
		});
	});
}
