import type {
	CreateTimerPriorityQueue,
	TimerPriorityQueue,
	TimerPriorityQueueContext,
} from "@aikirun/types/infra/timer";

/**
 * A queue's timers are processed in the order they are due. Schedules have their own queue so
 * that when thousands are due at the same instant, a run started just after them doesn't have to
 * wait for them all.
 */
export interface TimerPriorityQueues {
	runs: TimerPriorityQueue;
	schedules: TimerPriorityQueue;
}

export function createTimerPriorityQueues(
	createTimerPriorityQueue: CreateTimerPriorityQueue,
	context: Omit<TimerPriorityQueueContext, "name">
): TimerPriorityQueues {
	return {
		runs: createTimerPriorityQueue({ ...context, name: "runs" }),
		schedules: createTimerPriorityQueue({ ...context, name: "schedules" }),
	};
}
