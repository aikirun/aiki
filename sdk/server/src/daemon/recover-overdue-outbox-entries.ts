import { streamChunks } from "@aikirun/lib/async";
import { chunkLazy, isNonEmptyArray, type NonEmptyArray } from "@aikirun/lib/collection/array";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { WorkflowRunStateQueued } from "@aikirun/types/workflow/run";
import { ulid } from "ulidx";

import type { PageProcessingConfig } from "../config/runtime";
import type { Repositories, TxRepositories } from "../infra/db/types";
import type { WorkflowRunStateTransitionRowInsert } from "../infra/db/types/workflow-run-or-task-state-transition";
import { createKeysetStreamCursorAdvancer } from "../lib/keyset-stream";
import { runConcurrentlyInSpans } from "../lib/span-concurrency";
import { ulidUpperBound } from "../lib/ulid";
import type { DaemonContext } from "../middleware/context";
import { stallRunsInTx } from "../service/stall-runs";

export interface RecoverOverdueOutboxEntriesDeps {
	repos: Repositories;
}

const advanceClaimedCursor = createKeysetStreamCursorAdvancer<{ id: string; claimedAt: TimestampMs }>({
	getOrder: (entry) => entry.claimedAt,
	getId: (entry) => entry.id,
});

const advancePublishedCursor = createKeysetStreamCursorAdvancer<{
	id: string;
	nextPublishAttemptRank: number;
}>({
	getOrder: (entry) => entry.nextPublishAttemptRank,
	getId: (entry) => entry.id,
});

export async function recoverOverdueOutboxEntries(
	context: DaemonContext,
	{ repos }: RecoverOverdueOutboxEntriesDeps,
	config: PageProcessingConfig & { claimIdleTimeoutMs: number; maxAgeMs: number }
): Promise<void> {
	const { claimIdleTimeoutMs, maxAgeMs, pageSize, chunk } = config;
	const cutoffMs = Date.now() - maxAgeMs;
	const maxIdToStall = cutoffMs >= 0 ? ulidUpperBound(cutoffMs) : undefined;

	for await (const staleEntries of streamChunks(
		(cursor) => repos.workflowRunOutbox.listStaleClaimed(context, { claimIdleTimeoutMs, limit: pageSize, cursor }),
		{
			advanceCursor: advanceClaimedCursor,
			until: (page) => page.length < pageSize,
		}
	)) {
		await runConcurrentlyInSpans(
			context,
			chunkLazy(staleEntries, chunk.size),
			async (entriesChunk, spanCtx) => {
				const entryIdsToRelease: string[] = [];
				const runIdsToRelease: string[] = [];
				const entryIdsToStall: string[] = [];
				const runIdsToStall: string[] = [];

				for (const { id, workflowRunId } of entriesChunk) {
					if (maxIdToStall !== undefined && id <= maxIdToStall) {
						entryIdsToStall.push(id);
						runIdsToStall.push(workflowRunId);
					} else {
						entryIdsToRelease.push(id);
						runIdsToRelease.push(workflowRunId);
					}
				}

				if (isNonEmptyArray(entryIdsToRelease) && isNonEmptyArray(runIdsToRelease)) {
					const staleClaimRunIds = await repos.transaction(async (txRepos) =>
						releaseStaleClaimsInTx(
							spanCtx,
							{ entryIds: entryIdsToRelease, runIds: runIdsToRelease, claimIdleTimeoutMs },
							txRepos
						)
					);
					spanCtx.logger.debug("Recovered stale claimed outbox entries", { "aiki.count": staleClaimRunIds.length });
				}

				if (isNonEmptyArray(entryIdsToStall) && isNonEmptyArray(runIdsToStall)) {
					const stalledRunIds = await repos.transaction(async (txRepos) =>
						stallStaleClaimedRunsInTx(
							spanCtx,
							{ entryIds: entryIdsToStall, runIds: runIdsToStall, claimIdleTimeoutMs },
							txRepos
						)
					);
					if (isNonEmptyArray(stalledRunIds)) {
						spanCtx.logger.info("Stalled stale claimed runs", { "aiki.count": stalledRunIds.length });
					}
				}
			},
			{ concurrency: chunk.maxConcurrency }
		);
	}

	for await (const publishableEntries of streamChunks(
		(cursor) => repos.workflowRunOutbox.listDueForRepublish(context, { limit: pageSize, cursor }),
		{
			advanceCursor: advancePublishedCursor,
			until: (page) => page.length < pageSize,
		}
	)) {
		await runConcurrentlyInSpans(
			context,
			chunkLazy(publishableEntries, chunk.size),
			async (entriesChunk, spanCtx) => {
				const entryIds = entriesChunk.map((entry) => entry.id);
				if (!isNonEmptyArray(entryIds)) {
					return;
				}

				await repos.workflowRunOutbox.returnPublishedToPending(spanCtx, entryIds);
				spanCtx.logger.debug("Recovered publishable outbox entries", { "aiki.count": entriesChunk.length });
			},
			{ concurrency: chunk.maxConcurrency }
		);
	}
}

async function releaseStaleClaimsInTx(
	context: DaemonContext,
	params: {
		entryIds: NonEmptyArray<string>;
		runIds: NonEmptyArray<string>;
		claimIdleTimeoutMs: number;
	},
	txRepos: TxRepositories
): Promise<string[]> {
	// Other transactions lock runs before outbox, so do the same here to prevent deadlocks
	await txRepos.workflowRun.bulkLock(context, params.runIds);

	const staleClaimEntries = await txRepos.workflowRunOutbox.returnStaleClaimedToPending(context, {
		ids: params.entryIds,
		claimIdleTimeoutMs: params.claimIdleTimeoutMs,
	});
	const staleClaimRunIds = staleClaimEntries.map((claim) => claim.workflowRunId);
	if (!isNonEmptyArray(staleClaimRunIds)) {
		return [];
	}

	const releasedRuns = await txRepos.workflowRun.bulkReleaseToQueued(context, staleClaimRunIds);

	if (isNonEmptyArray(releasedRuns)) {
		const stateTransitionEntries: WorkflowRunStateTransitionRowInsert[] = [];
		const stateTransitionUpdates: {
			filter: { namespaceId: NamespaceId; id: string };
			update: { stateTransitionId: string };
		}[] = [];

		for (const run of releasedRuns) {
			const stateTransitionId = ulid();
			stateTransitionEntries.push({
				id: stateTransitionId,
				workflowRunId: run.id,
				type: "workflow_run",
				attempt: run.attempts,
				revision: run.revision,
				state: { status: "queued", reason: "recovery" } satisfies WorkflowRunStateQueued,
			});
			stateTransitionUpdates.push({
				filter: { namespaceId: run.namespaceId as NamespaceId, id: run.id },
				update: { stateTransitionId },
			});
		}

		if (isNonEmptyArray(stateTransitionEntries) && isNonEmptyArray(stateTransitionUpdates)) {
			await txRepos.workflowRunOrTaskStateTransition.appendBatch(stateTransitionEntries);
			await txRepos.workflowRun.bulkSetLatestStateTransitionId(stateTransitionUpdates);
		}
	}

	return staleClaimRunIds;
}

async function stallStaleClaimedRunsInTx(
	context: DaemonContext,
	params: {
		entryIds: NonEmptyArray<string>;
		runIds: NonEmptyArray<string>;
		claimIdleTimeoutMs: number;
	},
	txRepos: TxRepositories
): Promise<string[]> {
	// Other transactions lock runs before outbox, so do the same here to prevent deadlocks
	await txRepos.workflowRun.bulkLock(context, params.runIds);

	const staleRunIds = await txRepos.workflowRunOutbox.deleteStaleClaimed(
		context,
		params.entryIds,
		params.claimIdleTimeoutMs
	);
	if (!isNonEmptyArray(staleRunIds)) {
		return [];
	}

	return stallRunsInTx(
		context,
		{ reason: "aged_out", runIds: staleRunIds, fromStatuses: ["queued", "running"] },
		txRepos
	);
}
