import { streamChunks } from "@aikirun/lib/async";
import { asNonEmptyArray, chunkLazy, isNonEmptyArray } from "@aikirun/lib/collection/array";

import type { PageProcessingConfig } from "../config/runtime";
import type { Repositories } from "../infra/db/types";
import { runConcurrently } from "../lib/concurrency";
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
	const maxId = ulidUpperBound(Date.now() - maxAgeMs);

	for await (const undeliverableEntries of streamChunks(
		(cursorId) => repos.workflowRunOutbox.listUndeliverable(context, { maxId, limit: pageSize, cursorId }),
		{
			advanceCursor: advanceStreamCursor,
			until: (page) => page.length < pageSize,
		}
	)) {
		await runConcurrently(
			context,
			chunkLazy(undeliverableEntries, chunk.size),
			async (entriesChunk, spanCtx) => {
				const undeliverableRunIds = asNonEmptyArray(entriesChunk.map((entry) => entry.workflowRunId));
				const stalledRunIds = await repos.transaction(async (txRepos) => {
					const stalledIds = await stallRunsInTx(spanCtx, undeliverableRunIds, ["queued"], txRepos);
					if (isNonEmptyArray(stalledIds)) {
						await txRepos.workflowRunOutbox.deleteByWorkflowRunIds(stalledIds);
					}
					return stalledIds;
				});
				spanCtx.logger.info("Stalled undeliverable runs", { "aiki.count": stalledRunIds.length });
			},
			{ concurrency: chunk.maxConcurrency }
		);
	}
}
