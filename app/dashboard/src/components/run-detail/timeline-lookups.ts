import type {
	ChildWorkflowRunInfo,
	TerminalChildWorkflowRunSignal,
	TerminalWorkflowRunStatus,
	WorkflowRunStatus,
} from "@aikirun/types/workflow/run";
import type { TaskStateTransition, WorkflowRunStateTransition } from "@aikirun/types/workflow/state-transition";
import type { TaskInfo } from "@aikirun/types/workflow/task";

import { describeChildFailure } from "./RunFailure";

export interface TimelineLookups {
	childWorkflowById: Map<string, ChildWorkflowRunInfo>;
	childrenByRunTransitionId: Map<string, ChildWorkflowRunInfo[]>;
	foldedTransitionByRunTransitionId: Map<string, FoldedRunTransition>;
	foldedRunTransitionIds: Set<string>;
	timingByRunTransitionId: Map<string, RunStateTiming>;
	wakeContextByRunTransitionId: Map<string, ScheduledContext>;
	taskById: Map<string, TaskInfo>;
	clientCodecApplied: boolean;
	causeErrors: Map<number, string>;
}

export interface ScheduledContext {
	eventDataName?: string;
	eventTimedOut?: boolean;
	childWorkflowStatus?: TerminalWorkflowRunStatus;
	childWorkflowTimedOut?: boolean;
}

export interface FoldedRunTransition {
	transition: WorkflowRunStateTransition;
	index: number;
}

export type RunStateTiming =
	| { type: "ran"; ranMs: number }
	| { type: "waited"; waitedMs: number }
	| { type: "scheduled"; queuedAfterMs: number; queueMs: number | undefined }
	| { type: "queued"; queueMs: number };

const WAIT_STATUSES: ReadonlySet<WorkflowRunStatus> = new Set([
	"paused",
	"sleeping",
	"awaiting_event",
	"awaiting_retry",
	"awaiting_task_retry",
	"awaiting_child_workflow",
	"awaiting_fix",
	"stalled",
]);

export interface TaskActivity {
	taskId: string;
	first: TaskStateTransition;
	last: TaskStateTransition;
	transitions: TaskStateTransition[];
}

export type ExecutionRow =
	| { type: "task"; taskActivity: TaskActivity }
	| { type: "child"; child: ChildWorkflowRunInfo };

function rowSequence(row: ExecutionRow): number {
	return row.type === "task" ? row.taskActivity.first.sequence : row.child.parentWorkflowRunSequence;
}

function compareRows(a: ExecutionRow, b: ExecutionRow): number {
	const bySequence = rowSequence(a) - rowSequence(b);
	if (bySequence !== 0) {
		return bySequence;
	}
	// A child numbered k was started right after the task transition numbered k.
	if (a.type !== b.type) {
		return a.type === "task" ? -1 : 1;
	}
	return a.type === "child" && b.type === "child" ? a.child.id.localeCompare(b.child.id) : 0;
}

export function orderRows(tasks: TaskActivity[], children: ChildWorkflowRunInfo[]): ExecutionRow[] {
	const rows: ExecutionRow[] = [];
	for (const taskActivity of tasks) {
		rows.push({ type: "task", taskActivity });
	}
	for (const child of children) {
		rows.push({ type: "child", child });
	}
	return rows.sort(compareRows);
}

export function formatDuration(ms: number): string {
	if (ms < 1_000) return `${ms}ms`;
	if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`;
	if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
	return `${(ms / 3_600_000).toFixed(1)}h`;
}

export function buildTimelineLookups(
	transitions: Array<WorkflowRunStateTransition | TaskStateTransition>,
	childWorkflowRuns: Record<string, ChildWorkflowRunInfo>,
	terminalChildWorkflowRunSignals: Record<string, TerminalChildWorkflowRunSignal>,
	taskById: Map<string, TaskInfo>,
	clientCodecApplied: boolean
): TimelineLookups {
	const childWorkflowById = new Map<string, ChildWorkflowRunInfo>();
	for (const child of Object.values(childWorkflowRuns)) {
		childWorkflowById.set(child.id, child);
	}

	const childrenByRunTransitionId = new Map<string, ChildWorkflowRunInfo[]>();
	for (const child of childWorkflowById.values()) {
		let runTransition: WorkflowRunStateTransition | undefined;
		for (const t of transitions) {
			if (
				t.type === "workflow_run" &&
				t.revision <= child.parentWorkflowRunRevision &&
				(runTransition === undefined || t.revision > runTransition.revision)
			) {
				runTransition = t;
			}
		}
		if (runTransition === undefined) {
			continue;
		}
		const runTransitionChildren = childrenByRunTransitionId.get(runTransition.id);
		if (runTransitionChildren) {
			runTransitionChildren.push(child);
		} else {
			childrenByRunTransitionId.set(runTransition.id, [child]);
		}
	}

	const runTransitions: FoldedRunTransition[] = [];
	const runTransitionIdsWithTasks = new Set<string>();
	for (let i = 0; i < transitions.length; i++) {
		const t = transitions[i];
		if (t.type === "workflow_run") {
			runTransitions.push({ transition: t, index: i });
			continue;
		}
		const runTransition = runTransitions[runTransitions.length - 1];
		if (runTransition) {
			runTransitionIdsWithTasks.add(runTransition.transition.id);
		}
	}

	const foldedTransitionByRunTransitionId = new Map<string, FoldedRunTransition>();
	const foldedRunTransitionIds = new Set<string>();
	for (let k = 1; k < runTransitions.length - 1; k++) {
		const current = runTransitions[k];
		const { transition } = current;
		const previous = runTransitions[k - 1].transition;
		const isFoldable =
			transition.state.status === "queued" &&
			previous.state.status === "scheduled" &&
			!runTransitionIdsWithTasks.has(transition.id) &&
			!childrenByRunTransitionId.has(transition.id);
		if (isFoldable) {
			foldedTransitionByRunTransitionId.set(previous.id, current);
			foldedRunTransitionIds.add(transition.id);
		}
	}

	const timingByRunTransitionId = new Map<string, RunStateTiming>();
	for (let k = 0; k < runTransitions.length - 1; k++) {
		const { transition } = runTransitions[k];
		const next = runTransitions[k + 1].transition;
		const status = transition.state.status;
		if (foldedRunTransitionIds.has(transition.id)) {
			continue;
		}
		if (status === "running") {
			timingByRunTransitionId.set(transition.id, { type: "ran", ranMs: next.createdAt - transition.createdAt });
		} else if (status === "queued") {
			timingByRunTransitionId.set(transition.id, { type: "queued", queueMs: next.createdAt - transition.createdAt });
		} else if (status === "scheduled" && next.state.status === "queued") {
			const afterQueued = foldedTransitionByRunTransitionId.has(transition.id)
				? runTransitions[k + 2]?.transition
				: undefined;
			timingByRunTransitionId.set(transition.id, {
				type: "scheduled",
				queuedAfterMs: next.createdAt - transition.createdAt,
				queueMs: afterQueued ? afterQueued.createdAt - next.createdAt : undefined,
			});
		} else if (status === "scheduled" || WAIT_STATUSES.has(status)) {
			timingByRunTransitionId.set(transition.id, { type: "waited", waitedMs: next.createdAt - transition.createdAt });
		}
	}

	const scheduledContext = new Map<number, ScheduledContext>();
	const causeErrors = new Map<number, string>();

	for (let i = 0; i < transitions.length; i++) {
		const t = transitions[i];
		if (t.type !== "workflow_run") continue;
		const state = t.state;

		if ((state.status === "awaiting_retry" || state.status === "failed") && state.cause === "task") {
			for (let j = i - 1; j >= 0; j--) {
				const prev = transitions[j];
				if (
					prev.type === "task" &&
					prev.taskId === state.taskId &&
					(prev.taskState.status === "failed" || prev.taskState.status === "awaiting_retry")
				) {
					causeErrors.set(i, prev.taskState.error.message || "Unknown error");
					break;
				}
			}
		}

		if ((state.status === "awaiting_retry" || state.status === "failed") && state.cause === "child_workflow") {
			const childState = terminalChildWorkflowRunSignals[state.childWorkflowRunId]?.state;
			if (childState?.status === "failed") {
				causeErrors.set(i, describeChildFailure(childState));
			}
		}

		// Process scheduled transitions
		if (state.status === "scheduled" || state.status === "queued") {
			const reason = state.reason;
			const context: ScheduledContext = {};

			// Handle event - look up the previous awaiting_event transition
			if (reason === "event" || reason === "event_wait_timeout") {
				for (let j = i - 1; j >= 0; j--) {
					const prev = transitions[j];
					if (prev.type === "workflow_run" && prev.state.status === "awaiting_event") {
						context.eventDataName = prev.state.eventName;
						if (reason === "event_wait_timeout") {
							context.eventTimedOut = true;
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

	const wakeContextByRunTransitionId = new Map<string, ScheduledContext>();
	for (let k = 0; k < runTransitions.length - 1; k++) {
		const { transition } = runTransitions[k];
		const wakeContext = scheduledContext.get(runTransitions[k + 1].index);
		if (WAIT_STATUSES.has(transition.state.status) && wakeContext) {
			wakeContextByRunTransitionId.set(transition.id, wakeContext);
		}
	}

	return {
		childWorkflowById,
		childrenByRunTransitionId,
		foldedTransitionByRunTransitionId,
		foldedRunTransitionIds,
		timingByRunTransitionId,
		wakeContextByRunTransitionId,
		taskById,
		clientCodecApplied,
		causeErrors,
	};
}
