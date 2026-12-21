/** biome-ignore-all lint/style/noNonNullAssertion: Manifest boundaries are tracked, hence, we never exceed array boundaries */

import type {
	ChildWorkflowRunInfo,
	ReplayManifest,
	Sleep,
	UnconsumedManifestEntries,
	WorkflowRunAddress,
	WorkflowRunRecord,
} from "@aikirun/types/workflow/run";
import type { TaskAddress, TaskInfo } from "@aikirun/types/workflow/task";

export function createReplayManifest(
	run: Pick<WorkflowRunRecord, "tasks" | "childWorkflowRuns" | "sleeps">
): ReplayManifest {
	const { tasks, childWorkflowRuns, sleeps } = run;

	let totalEntries = 0;
	const taskCountByAddress: Record<string, number> = {};
	const childWorkflowRunCountByAddress: Record<string, number> = {};
	const sleepCountByDuration: Record<string, number> = {};

	for (const [address, tasksForAddress] of Object.entries(tasks)) {
		taskCountByAddress[address] = tasksForAddress.length;
		totalEntries += tasksForAddress.length;
	}
	for (const [address, childWorkflowRunsForAddress] of Object.entries(childWorkflowRuns)) {
		childWorkflowRunCountByAddress[address] = childWorkflowRunsForAddress.length;
		totalEntries += childWorkflowRunsForAddress.length;
	}
	for (const [durationMs, sleepsForDuration] of Object.entries(sleeps)) {
		sleepCountByDuration[durationMs] = sleepsForDuration.length;
		totalEntries += sleepsForDuration.length;
	}

	const nextTaskIndexByAddress: Record<string, number> = {};
	const nextChildWorkflowRunIndexByAddress: Record<string, number> = {};
	const nextSleepIndexByDuration: Record<string, number> = {};
	let consumedEntries = 0;

	return {
		consumeNextTask(address: TaskAddress): TaskInfo | undefined {
			const taskCount = taskCountByAddress[address] ?? 0;
			const nextIndex = nextTaskIndexByAddress[address] ?? 0;
			if (nextIndex >= taskCount) {
				return undefined;
			}

			const task = tasks[address]![nextIndex]!;
			nextTaskIndexByAddress[address] = nextIndex + 1;
			consumedEntries++;

			return task;
		},

		consumeNextChildWorkflowRun(address: WorkflowRunAddress): ChildWorkflowRunInfo | undefined {
			const childWorkflowRunCount = childWorkflowRunCountByAddress[address] ?? 0;
			const nextIndex = nextChildWorkflowRunIndexByAddress[address] ?? 0;
			if (nextIndex >= childWorkflowRunCount) {
				return undefined;
			}

			const childWorkflowRun = childWorkflowRuns[address]![nextIndex]!;
			nextChildWorkflowRunIndexByAddress[address] = nextIndex + 1;
			consumedEntries++;

			return childWorkflowRun;
		},

		consumeNextSleep(durationMs: number): Sleep | undefined {
			const sleepCount = sleepCountByDuration[durationMs] ?? 0;
			const nextIndex = nextSleepIndexByDuration[durationMs] ?? 0;
			if (nextIndex >= sleepCount) {
				return undefined;
			}

			const sleep = sleeps[durationMs]![nextIndex]!;
			nextSleepIndexByDuration[durationMs] = nextIndex + 1;
			consumedEntries++;

			return sleep;
		},

		hasUnconsumedEntries(): boolean {
			return consumedEntries < totalEntries;
		},

		getUnconsumedEntries(): UnconsumedManifestEntries {
			const taskIds: string[] = [];
			const childWorkflowRunIds: string[] = [];
			const sleepIds: string[] = [];

			for (const [address, taskCount] of Object.entries(taskCountByAddress)) {
				const tasksForAddress = tasks[address]!;
				const nextIndex = nextTaskIndexByAddress[address] ?? 0;

				for (let i = nextIndex; i < taskCount; i++) {
					taskIds.push(tasksForAddress[i]!.id);
				}
			}

			for (const [address, childWorkflowRunCount] of Object.entries(childWorkflowRunCountByAddress)) {
				const childWorkflowRunsForAddress = childWorkflowRuns[address]!;
				const nextIndex = nextChildWorkflowRunIndexByAddress[address] ?? 0;

				for (let i = nextIndex; i < childWorkflowRunCount; i++) {
					childWorkflowRunIds.push(childWorkflowRunsForAddress[i]!.id);
				}
			}

			for (const [durationMs, sleepCount] of Object.entries(sleepCountByDuration)) {
				const sleepsForDuration = sleeps[durationMs]!;
				const nextIndex = nextSleepIndexByDuration[durationMs] ?? 0;

				for (let i = nextIndex; i < sleepCount; i++) {
					sleepIds.push(sleepsForDuration[i]!.id);
				}
			}

			return { taskIds, childWorkflowRunIds, sleepIds };
		},
	};
}
