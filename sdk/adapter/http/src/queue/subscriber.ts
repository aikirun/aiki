import { chunkLazy, isNonEmptyArray, type NonEmptyArray, shuffleArray } from "@aikirun/lib/collection/array";
import { getRetryParams } from "@aikirun/lib/retry";
import type {
	CreateSubscriber,
	Subscriber,
	SubscriberDelayParams,
	WorkflowRunMessage,
} from "@aikirun/types/infra/queue";
import type { WorkflowMeta } from "@aikirun/types/workflow";
import type { WorkflowRunId } from "@aikirun/types/workflow/run";

const MAX_RUNS_PER_CLAIM = 100;
const MAX_QUEUES_PER_CLAIM = 50;

export interface HttpSubscriberOptions {
	intervalMs?: number;
	maxRetryIntervalMs?: number;
}

export function httpSubscriber(options?: HttpSubscriberOptions): CreateSubscriber {
	const intervalMs = options?.intervalMs ?? 1_000;
	const maxRetryIntervalMs = options?.maxRetryIntervalMs ?? 30_000;

	const getNextDelay = (delayParams: SubscriberDelayParams) => {
		switch (delayParams.type) {
			case "no_work":
				return intervalMs;
			case "retry": {
				const retryParams = getRetryParams(delayParams.attemptNumber, {
					type: "jittered",
					maxAttempts: Number.POSITIVE_INFINITY,
					baseDelayMs: intervalMs,
					maxDelayMs: maxRetryIntervalMs,
				});
				if (!retryParams.retriesLeft) {
					return maxRetryIntervalMs;
				}
				return retryParams.delayMs;
			}
			default:
				return delayParams satisfies never;
		}
	};

	return ({ api, workflows, pools, logger, signal }): Subscriber => {
		return {
			getNextDelay,
			async getReadyRuns(size: number): Promise<WorkflowRunMessage[]> {
				const runs: WorkflowRunMessage[] = [];
				for (const request of splitIntoRequests(workflows, pools)) {
					const freeSlots = size - runs.length;
					if (freeSlots <= 0) {
						break;
					}

					try {
						const response = await api.workflowRun.claimReadyV1(
							{ ...request, limit: Math.min(freeSlots, MAX_RUNS_PER_CLAIM) },
							{ signal }
						);
						for (const run of response.runs) {
							runs.push({ data: { id: run.id as WorkflowRunId } });
						}
					} catch (err) {
						const hasClaimedRuns = runs.length > 0;
						if (!hasClaimedRuns) {
							throw err;
						}
						if (!signal.aborted) {
							logger.warn("Claim request failed, continuing with the runs already claimed", { err });
						}
						break;
					}
				}
				return runs;
			},
		};
	};
}

// A busy worker may only get through the first few requests. Shuffling keeps the same workflows
// and pools from always being last.
function* splitIntoRequests(workflows: NonEmptyArray<WorkflowMeta>, pools: string[] | undefined) {
	if (!isNonEmptyArray(pools)) {
		for (const workflowsChunk of chunkLazy(shuffleArray(workflows), MAX_QUEUES_PER_CLAIM)) {
			yield { workflows: workflowsChunk };
		}
		return;
	}

	for (const poolsChunk of chunkLazy(shuffleArray(pools), MAX_QUEUES_PER_CLAIM)) {
		const workflowsPerRequest = Math.floor(MAX_QUEUES_PER_CLAIM / poolsChunk.length);
		for (const workflowsChunk of chunkLazy(shuffleArray(workflows), workflowsPerRequest)) {
			yield { workflows: workflowsChunk, pools: poolsChunk };
		}
	}
}
