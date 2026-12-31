import type { ApiClient } from "@aikirun/types/client";

import { createCancelChildRuns } from "./cancel-child-runs";
import type { AnyWorkflowVersion } from "../workflow-version";

export function getSystemWorkflows(api: ApiClient): AnyWorkflowVersion[] {
	const { cancelChildRunsV1, cancelChildRunsV2 } = createCancelChildRuns(api);
	return [cancelChildRunsV1, cancelChildRunsV2];
}
