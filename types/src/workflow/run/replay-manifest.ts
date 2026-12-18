import type { ChildWorkflowRunInfo, WorkflowRunAddress } from "./run";
import type { Sleep } from "./sleep";
import type { TaskAddress, TaskInfo } from "../task";

export interface ReplayManifest {
	consumeNextTask(address: TaskAddress): TaskInfo | undefined;

	consumeNextChildWorkflowRun(address: WorkflowRunAddress): ChildWorkflowRunInfo | undefined;

	consumeNextSleep(durationMs: number): Sleep | undefined;

	hasUnconsumedEntries(): boolean;

	getUnconsumedEntries(): UnconsumedManifestEntries;
}

export interface UnconsumedManifestEntries {
	taskIds: string[];
	childWorkflowRunIds: string[];
	sleepIds: string[];
}
