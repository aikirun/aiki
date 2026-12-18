export interface RunConcurrentlyOptions<Item> {
	concurrency?: number;
	failFast?: boolean;
	signal?: AbortSignal;
	onError: (err: unknown, item: Item) => void;
}

export async function runConcurrently<Item>(
	items: Iterable<Item>,
	fn: (item: Item) => Promise<void>,
	options: RunConcurrentlyOptions<Item>
): Promise<void> {
	const concurrency = options.concurrency ?? 5;
	const failFast = options.failFast ?? false;
	const { signal, onError } = options;

	const iterator = items[Symbol.iterator]();
	let stopped = false;

	async function worker(): Promise<void> {
		while (true) {
			if (stopped || signal?.aborted) {
				return;
			}

			const next = iterator.next();
			if (next.done) {
				return;
			}

			const item = next.value;
			try {
				await fn(item);
			} catch (err) {
				onError(err, item);
				if (failFast) {
					stopped = true;
					return;
				}
			}
		}
	}

	const workerCount = Math.min(concurrency, Array.isArray(items) ? items.length : concurrency);
	const workers: Promise<void>[] = [];
	for (let i = 0; i < workerCount; i++) {
		workers.push(worker());
	}

	await Promise.all(workers);
}
