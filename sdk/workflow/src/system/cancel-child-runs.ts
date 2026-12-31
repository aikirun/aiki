import { chunkLazy, isNonEmptyArray } from "@aikirun/lib/collection/array";
import type { ApiClient } from "@aikirun/types/client";
import { NON_TERMINAL_WORKFLOW_RUN_STATUSES } from "@aikirun/types/workflow/run";

import { task } from "../task";
import { workflow } from "../workflow";

const MAX_RUN_IDS_PER_CANCEL_REQUEST = 100;

export const createCancelChildRuns = (api: ApiClient) => {
	const listNonTerminalChildRuns = task({
		name: "list-non-terminal-child-runs",
		async handler(runId: string) {
			const { runs } = await api.workflowRun.listChildRunsV1({
				id: runId,
				childRunStatus: NON_TERMINAL_WORKFLOW_RUN_STATUSES,
			});
			return runs.map((childRun) => childRun.id);
		},
	});

	const cancelRuns = task({
		name: "cancel-runs",
		async handler(runIds: string[]) {
			const { cancelledIds } = await api.workflowRun.cancelByIdsV1({ ids: runIds });
			return cancelledIds;
		},
	});

	const cancelChildRuns = workflow({ name: "cancel-child-runs" });

	const cancelChildRunsV1 = cancelChildRuns.v("1.0.0", {
		async handler(run, runId: string) {
			const childRunIds = await listNonTerminalChildRuns.start(run, runId);
			if (!isNonEmptyArray(childRunIds)) {
				return;
			}
			await cancelRuns.start(run, childRunIds);
		},
	});

	const cancelChildRunsV2 = cancelChildRuns.v("2.0.0", {
		async handler(run, runId: string) {
			const childRunIds = await listNonTerminalChildRuns.start(run, runId);
			for (const childRunIdChunk of chunkLazy(childRunIds, MAX_RUN_IDS_PER_CANCEL_REQUEST)) {
				await cancelRuns.start(run, childRunIdChunk);
			}
		},
	});

	return {
		/** @deprecated Runs started before 2.0.0 still replay on this version. Remove it once none are left. */
		cancelChildRunsV1,
		cancelChildRunsV2,
	};
};
