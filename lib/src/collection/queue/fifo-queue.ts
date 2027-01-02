export interface FifoQueue<T> {
	push(value: T): void;
	popFirst(): T | undefined;
}

interface QueueItem<T> {
	value: T;
	next: QueueItem<T> | undefined;
}

/**
 * First-in, first-out queue. Both operations take constant time, unlike `Array.shift`,
 * which can move every remaining element.
 */
export function createFifoQueue<T>(): FifoQueue<T> {
	let first: QueueItem<T> | undefined;
	let last: QueueItem<T> | undefined;

	return {
		push(value) {
			const item: QueueItem<T> = { value, next: undefined };
			if (last) {
				last.next = item;
			} else {
				first = item;
			}
			last = item;
		},
		popFirst() {
			const item = first;
			first = item?.next;
			if (!first) {
				last = undefined;
			}
			return item?.value;
		},
	};
}
