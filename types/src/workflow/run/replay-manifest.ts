import type { ChildWorkflowRunInfo, WorkflowRunAddress } from "./run";
import type { Sleep } from "./sleep";
import type { TaskAddress, TaskInfo } from "../task";

export interface ReplayManifest {
	consumeNextTask(address: TaskAddress): TaskInfo | undefined;

	consumeNextChildWorkflowRun(address: WorkflowRunAddress): ChildWorkflowRunInfo | undefined;

	consumeNextSleep(durationMs: number): Sleep | undefined;

	hasUnconsumedEntries(): boolean;

	getUnconsumedEntries(): UnconsumedManifestEntry[];
}

export type ReplayableCall =
	| { type: "task"; name: string; inputHash: string }
	| { type: "child_workflow"; name: string; versionId: string; inputHash: string; referenceId?: string }
	| { type: "sleep"; durationMs: number };

export type UnconsumedManifestEntry = ReplayableCall & { id: string };
