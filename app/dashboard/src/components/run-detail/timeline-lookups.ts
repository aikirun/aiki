import type {
	ChildWorkflowRunInfo,
	EventInfo,
	EventWaitTimeout,
	TerminalChildWorkflowRunSignal,
} from "@aikirun/types/workflow/run";
import type { TaskStateTransition, WorkflowRunStateTransition } from "@aikirun/types/workflow/state-transition";
import type { TaskInfo } from "@aikirun/types/workflow/task";

export interface TimelineLookups {
	childWorkflowById: Map<string, ChildWorkflowRunInfo>;
	taskById: Map<string, TaskInfo>;
	scheduledContext: Map<
		number,
		{
			eventData?: unknown;
			eventDataName?: string;
			eventTimedOut?: boolean;
			actualSleepDuration?: string;
			childWorkflowStatus?: string;
			childWorkflowTimedOut?: boolean;
			scheduledByChildWorkflowRunId?: string;
		}
	>;
}

export type ScheduledContext = NonNullable<ReturnType<TimelineLookups["scheduledContext"]["get"]>>;

export function formatDuration(ms: number): string {
	if (ms < 1_000) return `${ms}ms`;
	if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`;
	if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
	return `${(ms / 3_600_000).toFixed(1)}h`;
}

export function buildTimelineLookups(
	transitions: Array<WorkflowRunStateTransition | TaskStateTransition>,
	eventsOrWaitTimeouts: Record<string, (EventInfo | EventWaitTimeout)[]>,
	childWorkflowRuns: Record<string, ChildWorkflowRunInfo>,
	terminalChildWorkflowRunSignals: Record<string, TerminalChildWorkflowRunSignal>,
	taskById: Map<string, TaskInfo>
): TimelineLookups {
	const childWorkflowById = new Map<string, ChildWorkflowRunInfo>();
	for (const child of Object.values(childWorkflowRuns)) {
		childWorkflowById.set(child.id, child);
	}

	const scheduledContext = new Map<number, ScheduledContext>();

	for (let i = 0; i < transitions.length; i++) {
		const t = transitions[i];
		if (t.type !== "workflow_run") continue;
		const state = t.state;

		// Process scheduled transitions
		if (state.status === "scheduled" || state.status === "queued") {
			const reason = state.reason;
			const context: ScheduledContext = {};

			// A sleep that ran its full length lasted from the transition into sleeping to this one
			if (reason === "wakeup") {
				for (let j = i - 1; j >= 0; j--) {
					const prev = transitions[j];
					if (prev.type === "workflow_run" && prev.state.status === "sleeping") {
						context.actualSleepDuration = formatDuration(t.createdAt - prev.createdAt);
						break;
					}
				}
			}

			// Handle event - look up the previous awaiting_event transition
			if (reason === "event" || reason === "event_wait_timeout") {
				for (let j = i - 1; j >= 0; j--) {
					const prev = transitions[j];
					if (prev.type === "workflow_run" && prev.state.status === "awaiting_event") {
						const eventName = prev.state.eventName;
						context.eventDataName = eventName;
						if (reason === "event_wait_timeout") {
							context.eventTimedOut = true;
							break;
						}
						// The event row carries the event data; it also classifies transitions written before the
						// reason split, whose timed-out waits are labelled "event".
						const nameEventsOrWaitTimeouts = eventsOrWaitTimeouts[eventName];
						if (nameEventsOrWaitTimeouts && nameEventsOrWaitTimeouts.length > 0) {
							let eventIndex = 0;
							for (let k = 0; k < j; k++) {
								const t2 = transitions[k];
								if (
									t2.type === "workflow_run" &&
									t2.state.status === "awaiting_event" &&
									t2.state.eventName === eventName
								) {
									eventIndex++;
								}
							}
							const eventOrWaitTimeout = nameEventsOrWaitTimeouts[eventIndex];
							if (eventOrWaitTimeout?.type === "event") {
								context.eventData = eventOrWaitTimeout.data;
							} else if (eventOrWaitTimeout?.type === "timeout") {
								context.eventTimedOut = true;
							}
						}
						break;
					}
				}
			}

			// Handle child_workflow - look up the previous awaiting_child_workflow transition
			if (reason === "child_workflow" || reason === "child_workflow_wait_timeout") {
				for (let j = i - 1; j >= 0; j--) {
					const prev = transitions[j];
					if (prev.type === "workflow_run" && prev.state.status === "awaiting_child_workflow") {
						const childId = prev.state.childWorkflowRunId;
						context.scheduledByChildWorkflowRunId = childId;
						if (reason === "child_workflow_wait_timeout") {
							context.childWorkflowTimedOut = true;
							break;
						}
						// A wake means the child reached a terminal state; the terminal signal carries it.
						const terminalSignal = terminalChildWorkflowRunSignals[childId];
						if (terminalSignal) {
							context.childWorkflowStatus = terminalSignal.state.status;
						}
						break;
					}
				}
			}

			if (Object.keys(context).length > 0) {
				scheduledContext.set(i, context);
			}
		}
	}

	return { childWorkflowById, taskById, scheduledContext };
}
