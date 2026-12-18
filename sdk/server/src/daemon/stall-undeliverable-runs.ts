import { streamChunks } from "@aikirun/lib/async";
import { asNonEmptyArray, chunkLazy, isNonEmptyArray, type NonEmptyArray } from "@aikirun/lib/collection/array";

import type { PageProcessingConfig } from "../config/runtime";
import type { Repositories, TxRepositories } from "../infra/db/types";
import { runConcurrentlyInSpans } from "../lib/span-concurrency";
import { ulidUpperBound } from "../lib/ulid";
import type { DaemonContext } from "../middleware/context";
import { stallRunsInTx } from "../service/stall-runs";

export interface StallUndeliverableRunsDeps {
	repos: Repositories;
}

const advanceStreamCursor = (_cursor: string | undefined, item: { id: string }) => item.id;

export async function stallUndeliverableRuns(
	context: DaemonContext,
	{ repos }: StallUndeliverableRunsDeps,
	config: PageProcessingConfig & { maxAgeMs: number }
): Promise<void> {
	const { pageSize, chunk, maxAgeMs } = config;
	const cutoffMs = Date.now() - maxAgeMs;
	const maxId = cutoffMs >= 0 ? ulidUpperBound(cutoffMs) : undefined;
	if (maxId === undefined) {
		return;
	}

	for await (const undeliverableEntries of streamChunks(
		(cursorId) => repos.workflowRunOutbox.listUndeliverable(context, { maxId, limit: pageSize, cursorId }),
		{
			advanceCursor: advanceStreamCursor,
			until: (page) => page.length < pageSize,
		}
	)) {
		await runConcurrentlyInSpans(
			context,
			chunkLazy(undeliverableEntries, chunk.size),
			async (entriesChunk, spanCtx) => {
				const undeliverableRunIds = asNonEmptyArray(entriesChunk.map((entry) => entry.workflowRunId));
				const stalledRunIds = await repos.transaction(async (txRepos) =>
					stallUndeliverableRunsInTx(spanCtx, undeliverableRunIds, txRepos)
				);
				spanCtx.logger.info("Stalled undeliverable runs", { "aiki.count": stalledRunIds.length });
			},
			{ concurrency: chunk.maxConcurrency }
		);
	}
}

async function stallUndeliverableRunsInTx(
	context: DaemonContext,
	undeliverableRunIds: NonEmptyArray<string>,
	txRepos: TxRepositories
): Promise<string[]> {
	const stalledRunIds = await stallRunsInTx(context, undeliverableRunIds, ["queued"], txRepos);
	if (isNonEmptyArray(stalledRunIds)) {
		await txRepos.workflowRunOutbox.deleteByWorkflowRunIds(stalledRunIds);
	}
	return stalledRunIds;
}
