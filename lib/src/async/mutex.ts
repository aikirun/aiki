import { createFifoQueue, type FifoQueue } from "../collection/queue";

type ReleaseFn = () => void;

export interface Mutex {
	/**
	 * Takes the next place in line and gives back the function that releases this lock.
	 * It is returned directly when the mutex is free, so the caller can go on without awaiting.
	 * Otherwise it comes in a promise that resolves once every earlier lock has released.
	 * Releasing twice is a no-op.
	 */
	acquire(): ReleaseFn | Promise<ReleaseFn>;
	/**
	 * Runs `fn` while holding the mutex and releases it when `fn` settles.
	 */
	runExclusive<T>(fn: () => Promise<T>): Promise<T>;
}

interface Waiter {
	unblock: () => void;
}

interface MutexHeldState {
	type: "held";
	waiters: FifoQueue<Waiter> | undefined;
}

type MutexState = { type: "free" } | MutexHeldState;

/**
 * Async mutex. Holders are served in the order they called `acquire`.
 * It is not re-entrant: acquiring again while holding waits on yourself forever.
 */
export function createMutex(): Mutex {
	let state: MutexState = { type: "free" };

	const createReleaseFn = (heldState: MutexHeldState): ReleaseFn => {
		let released = false;
		return () => {
			if (released) {
				return;
			}
			released = true;

			const nextWaiter = heldState.waiters?.popFirst();
			if (nextWaiter) {
				nextWaiter.unblock();
			} else {
				state = { type: "free" };
			}
		};
	};

	const acquire = (): ReleaseFn | Promise<ReleaseFn> => {
		if (state.type === "free") {
			const heldState: MutexHeldState = { type: "held", waiters: undefined };
			state = heldState;
			return createReleaseFn(heldState);
		}
		const heldState = state;
		heldState.waiters ??= createFifoQueue();
		const { waiters } = heldState;
		return new Promise((resolve) => waiters.push({ unblock: () => resolve(createReleaseFn(heldState)) }));
	};

	return {
		acquire,
		async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
			const acquireResult = acquire();
			const release = acquireResult instanceof Promise ? await acquireResult : acquireResult;
			try {
				return await fn();
			} finally {
				release();
			}
		},
	};
}
