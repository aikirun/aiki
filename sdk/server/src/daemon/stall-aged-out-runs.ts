import { streamChunks } from "@aikirun/lib/async";
import { asNonEmptyArray, chunkLazy, isNonEmptyArray, type NonEmptyArray } from "@aikirun/lib/collection/array";

import type { PageProcessingConfig } from "../config/runtime";
import type { Repositories, TxRepositories } from "../infra/db/types";
import { runConcurrentlyInSpans } from "../lib/span-concurrency";
import { ulidUpperBound } from "../lib/ulid";
import type { DaemonContext } from "../middleware/context";
import { stallRunsInTx } from "../service/stall-runs";

export interface StallAgedOutRunsDeps {
	repos: Repositories;
}

const advanceStreamCursor = (_cursor: string | undefined, item: { id: string }) => item.id;

export async function stallAgedOutRuns(
	context: DaemonContext,
	{ repos }: StallAgedOutRunsDeps,
	config: PageProcessingConfig & { maxAgeMs: number }
): Promise<void> {
	const { pageSize, chunk, maxAgeMs } = config;
	const cutoffMs = Date.now() - maxAgeMs;
	const maxId = cutoffMs >= 0 ? ulidUpperBound(cutoffMs) : undefined;
	if (maxId === undefined) {
		return;
	}

	for await (const agedOutEntries of streamChunks(
		(cursorId) => repos.workflowRunOutbox.listAgedOutUnclaimed(context, { maxId, limit: pageSize, cursorId }),
		{
			advanceCursor: advanceStreamCursor,
			until: (page) => page.length < pageSize,
		}
	)) {
		await runConcurrentlyInSpans(
			context,
			chunkLazy(agedOutEntries, chunk.size),
			async (entriesChunk, spanCtx) => {
				const agedOutRunIds = asNonEmptyArray(entriesChunk.map((entry) => entry.workflowRunId));
				const stalledRunIds = await repos.transaction(async (txRepos) =>
					stallAgedOutRunsInTx(spanCtx, agedOutRunIds, txRepos)
				);
				spanCtx.logger.info("Stalled aged-out runs", { "aiki.count": stalledRunIds.length });
			},
			{ concurrency: chunk.maxConcurrency }
		);
	}
}

async function stallAgedOutRunsInTx(
	context: DaemonContext,
	agedOutRunIds: NonEmptyArray<string>,
	txRepos: TxRepositories
): Promise<string[]> {
	const stalledRunIds = await stallRunsInTx(
		context,
		{ reason: "aged_out", runIds: agedOutRunIds, fromStatuses: ["queued"] },
		txRepos
	);
	if (isNonEmptyArray(stalledRunIds)) {
		await txRepos.workflowRunOutbox.deleteByWorkflowRunIds(stalledRunIds);
	}
	return stalledRunIds;
}
