export interface TaskCallOrderTicket {
	/**
	 * Waits until every earlier `Task.start` call in this execution has finished its replay
	 * manifest check (or failed before reaching it). Returns `undefined` when all earlier
	 * calls have already released.
	 */
	waitForPrevious(): Promise<void> | undefined;
	/**
	 * Claims the next strictly increasing `callOrdinal` for a newly created task, or returns
	 * `undefined` when the run record did not include `nextTaskCallOrdinal` (older server).
	 * Must be called after `waitForPrevious()` resolves and before `release()` so ordinals
	 * follow invocation order without consuming numbers for replayed or failed calls.
	 */
	claimOrdinal(): number | undefined;
	/**
	 * Marks this call's manifest-check phase done so later calls can proceed. Idempotent.
	 */
	release(): void;
}

export type ClaimTaskCallOrder = () => TaskCallOrderTicket;

interface TurnSlot {
	released: boolean;
	promise: Promise<void>;
}

/**
 * Chains lightweight turns for one execution of a workflow run so concurrent `Task.start`
 * calls check and consume the replay manifest in invocation order even when async input
 * validation or hashing finishes out of order, and assigns strictly increasing `callOrdinal`
 * values starting from `initialOrdinal` only when a call creates a new task.
 *
 * When `initialOrdinal` is `undefined` (the run record came from an older server that does not
 * return `nextTaskCallOrdinal`), `claimOrdinal()` returns `undefined` so task creates omit
 * `callOrdinal` instead of guessing `0` and colliding on a newer server.
 */
export function createTaskCallOrderTracker(initialOrdinal?: number): ClaimTaskCallOrder {
	let nextOrdinal = initialOrdinal;
	let previousSlot: TurnSlot | undefined;

	return function claimTaskCallOrder(): TaskCallOrderTicket {
		const prev = previousSlot?.released ? undefined : previousSlot;

		let ordinal: number | undefined;
		let released = false;
		let resolveCurrent: (() => void) | undefined;
		const currentPromise = new Promise<void>((resolve) => {
			resolveCurrent = resolve;
		});

		const slot: TurnSlot = {
			released: false,
			promise: prev ? Promise.all([prev.promise, currentPromise]).then(() => undefined) : currentPromise,
		};
		void slot.promise.then(() => {
			slot.released = true;
		});

		previousSlot = slot;

		return {
			waitForPrevious() {
				return prev && !prev.released ? prev.promise : undefined;
			},
			claimOrdinal() {
				if (nextOrdinal === undefined) {
					return undefined;
				}
				if (ordinal === undefined) {
					ordinal = nextOrdinal++;
				}
				return ordinal;
			},
			release() {
				if (released) {
					return;
				}
				released = true;
				if (!prev || prev.released) {
					slot.released = true;
				}
				resolveCurrent?.();
			},
		};
	};
}
