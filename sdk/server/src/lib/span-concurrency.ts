import { runConcurrently } from "@aikirun/lib/async";

import type { Context } from "../middleware/context";
import { forkContext } from "../middleware/context";

export interface RunConcurrentlyInSpansOptions {
	concurrency?: number;
	failFast?: boolean;
}

export async function runConcurrentlyInSpans<Item, TContext extends Context>(
	context: TContext,
	items: Iterable<Item>,
	fn: (item: Item, spanCtx: TContext) => Promise<void>,
	options?: RunConcurrentlyInSpansOptions
): Promise<void> {
	let firstFailure: { err: unknown } | undefined;

	await runConcurrently(forkContextPerItem(context, items), ({ item, spanCtx }) => fn(item, spanCtx), {
		...options,
		signal: context.signal,
		onError: (err, { item, spanCtx }) => {
			if (firstFailure === undefined) {
				firstFailure = { err };
				return;
			}
			spanCtx.logger.error("Concurrent call failed", { item, err });
		},
	});

	if (firstFailure !== undefined) {
		throw firstFailure.err;
	}
}

function* forkContextPerItem<Item, TContext extends Context>(
	context: TContext,
	items: Iterable<Item>
): Generator<{ item: Item; spanCtx: TContext }> {
	for (const item of items) {
		yield { item, spanCtx: forkContext(context) };
	}
}
