import type { ConfigProvider } from "@aikirun/lib/config";
import type { Logger } from "@aikirun/lib/logger";
import type { BoundHasher } from "@aikirun/types/infra/hasher";
import { INTERNAL } from "@aikirun/types/symbols";
import type { WorkflowName, WorkflowVersionId } from "@aikirun/types/workflow";
import type { ReplayManifest, WorkflowRunId, WorkflowRunOptions } from "@aikirun/types/workflow/run";

import type { EventsDefinition } from "./event/definition";
import type { EventReceivers } from "./event/receiver";
import type { WorkflowExecutionConfig } from "./execution/config";
import type { CreateTaskExecutionTracker } from "./execution/task-execution-tracker";
import type { WorkflowRunHandle } from "./handle/workflow-run";
import type { Sleeper } from "./sleeper";

export interface WorkflowRun<Context, TEvents extends EventsDefinition = EventsDefinition> {
	id: WorkflowRunId;
	name: WorkflowName;
	versionId: WorkflowVersionId;
	options: WorkflowRunOptions;
	logger: Logger;
	sleep: Sleeper;
	events: EventReceivers<TEvents>;
	context: Context;
	[INTERNAL]: {
		handle: WorkflowRunHandle<unknown, Context, TEvents>;
		replayManifest: ReplayManifest;
		createTaskExecutionTracker: CreateTaskExecutionTracker;
		configProvider: ConfigProvider<WorkflowExecutionConfig>;
		hasher: BoundHasher;
		createContext: () => Context | Promise<Context>;
	};
}
