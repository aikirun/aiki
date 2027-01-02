import { MAX_TIMER_DELAY_MS } from "@aikirun/lib/async";
import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import { createMinHeap } from "@aikirun/lib/collection/heap";
import type {
	CreateTimerPriorityQueue,
	DueTimer,
	TimerAddResult,
	TimerEntry,
	TimerPriorityQueue,
	TimerPriorityQueueContext,
	TimerPriorityQueueWaiter,
	TimerType,
} from "@aikirun/types/infra/timer";

interface TimerHeapItem {
	rank: number;
	type: TimerType;
	id: string;
}

// Ascending by rank.
// Ties broken by lexicographical order of `${type}:${id}`.
function compareTimerItems(a: TimerHeapItem, b: TimerHeapItem): number {
	if (a.rank !== b.rank) {
		return a.rank - b.rank;
	}
	const am = `${a.type}:${a.id}`;
	const bm = `${b.type}:${b.id}`;
	if (am < bm) {
		return -1;
	}
	if (am > bm) {
		return 1;
	}
	return 0;
}

export interface InMemoryTimerPriorityQueue extends CreateTimerPriorityQueue {
	/**
	 * Drops the timers of every queue and any wake they left pending. Waiters already
	 * waiting on a queue stay attached and wake on what is added next.
	 */
	clear(): void;
}

function createQueue() {
	const heap = createMinHeap<TimerHeapItem>(compareTimerItems);
	const signals: number[] = [];

	const waiterHandles = new Set<{ wake: () => void }>();

	function drainSignals(): { rank: number } | null {
		let min: number | undefined;
		for (const signal of signals) {
			if (min === undefined || signal < min) {
				min = signal;
			}
		}
		signals.length = 0;
		return min === undefined ? null : { rank: min };
	}

	return {
		async add(params: { timers: NonEmptyArray<TimerEntry>; overdueRank: number }): Promise<TimerAddResult> {
			const { timers, overdueRank } = params;
			const minRank = heap.peek()?.rank;

			let proposedMinRank = timers[0].rank;
			for (const timer of timers) {
				if (timer.rank < proposedMinRank) {
					proposedMinRank = timer.rank;
				}
				heap.push({ rank: timer.rank, type: timer.type, id: timer.id });
			}

			// A signal exists to shorten the waiter's sleep. A timer that is not the
			// new earliest is already covered by the wake the waiter has scheduled
			// for the current earliest, so only a new front-of-queue sends one.
			if (minRank === undefined || proposedMinRank < minRank) {
				signals.push(proposedMinRank);
				waiterHandles.values().next().value?.wake();
			} else if (minRank <= overdueRank && signals.length === 0) {
				// An overdue front has no waiter about to pop it, so the wake the rule above
				// counts on is not coming. One pending signal is enough to bring a waiter back.
				signals.push(minRank);
				waiterHandles.values().next().value?.wake();
			}

			return { status: "added" };
		},

		async popDue({ maxRank, limit }: { maxRank: number; limit: number }): Promise<DueTimer[]> {
			const result: DueTimer[] = [];
			while (result.length < limit) {
				const next = heap.peek();
				if (next === undefined || next.rank > maxRank) {
					break;
				}
				heap.popMin();
				result.push({ rank: next.rank, type: next.type, id: next.id });
			}
			return result;
		},

		async peekNext(): Promise<{ rank: number } | null> {
			const next = heap.peek();
			return next === undefined ? null : { rank: next.rank };
		},

		createWaiter(): TimerPriorityQueueWaiter {
			let waiterHandle:
				| {
						timeout: ReturnType<typeof setTimeout> | undefined;
						wake: () => void;
						close: () => void;
				  }
				| undefined;
			let closed = false;

			return {
				async wait(timeoutSeconds: number): Promise<{ rank: number } | null> {
					if (closed) {
						return null;
					}
					if (signals.length > 0) {
						// Do not block if there are items in the set.
						// No need to peek the actual set since minSignal is min value in set
						return drainSignals();
					}

					return new Promise<{ rank: number } | null>((resolve) => {
						const detach = (): void => {
							if (waiterHandle) {
								if (waiterHandle.timeout !== undefined) {
									clearTimeout(waiterHandle.timeout);
								}
								waiterHandles.delete(waiterHandle);
								waiterHandle = undefined;
							}
						};

						waiterHandle = {
							// timeoutSeconds === 0 means block indefinitely
							// until a signal arrives or the waiter is closed
							timeout:
								timeoutSeconds > 0
									? setTimeout(
											() => {
												detach();
												signals.length = 0;
												resolve(null);
											},
											Math.min(timeoutSeconds * 1_000, MAX_TIMER_DELAY_MS)
										)
									: undefined,
							wake: () => {
								detach();
								// No need to do Math.min(popped, minSignal) cos wake is called sync after pop
								resolve(drainSignals());
							},
							close: () => {
								detach();
								resolve(null);
							},
						};

						waiterHandles.add(waiterHandle);
					});
				},

				async close(): Promise<void> {
					if (closed) {
						return;
					}
					closed = true;
					waiterHandle?.close();
				},
			};
		},

		clear(): void {
			while (heap.popMin() !== undefined) {}
			signals.length = 0;
		},
	};
}

/**
 * In-process TimerPriorityQueue backed by a min-heap and an internal signal queue.
 *
 * Returns a factory for creating the queues. Each call to `inMemoryTimerPriorityQueue()`
 * returns a new factory with its own timers.
 *
 * A factory keeps separate timers for each queue name, and every queue it returns for a
 * name has that name's timers. Stopping the server runtime and starting it again with the
 * same factory therefore keeps the queued timers. They are held in memory, so they are lost
 * when the process exits. `clear()` empties every queue.
 */
export function inMemoryTimerPriorityQueue(): InMemoryTimerPriorityQueue {
	const queueByName = new Map<string, ReturnType<typeof createQueue>>();

	const createTimerPriorityQueue = ({ name }: TimerPriorityQueueContext): TimerPriorityQueue => {
		let queue = queueByName.get(name);
		if (queue === undefined) {
			queue = createQueue();
			queueByName.set(name, queue);
		}
		return queue;
	};

	return Object.assign(createTimerPriorityQueue, {
		clear(): void {
			for (const queue of queueByName.values()) {
				queue.clear();
			}
		},
	});
}
