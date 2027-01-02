import type {
	ChildWorkflowRunInfo,
	SleepCompleted,
	WorkflowRunRecord,
	WorkflowRunState,
	WorkflowRunStatePaused,
	WorkflowRunStateRunning,
	WorkflowRunStatus,
} from "@aikirun/types/workflow/run";
import { Factory } from "fishery";

export const workflowRunStateByStatus: {
	[Status in WorkflowRunStatus]: Extract<WorkflowRunState, { status: Status }>;
} = {
	scheduled: { status: "scheduled", scheduledAt: 0, reason: "new" },
	queued: { status: "queued", reason: "new" },
	running: { status: "running" },
	paused: { status: "paused" },
	sleeping: { status: "sleeping", durationMs: 60_000, wakeupAt: 0 },
	awaiting_event: { status: "awaiting_event", eventName: "order-shipped" },
	awaiting_retry: {
		status: "awaiting_retry",
		cause: "self",
		nextAttemptAt: 0,
		error: { name: "Error", message: "boom" },
	},
	awaiting_task_retry: { status: "awaiting_task_retry", nextAttemptAt: 0 },
	awaiting_child_workflow: {
		status: "awaiting_child_workflow",
		childWorkflowRunId: "child-1",
	},
	awaiting_fix: {
		status: "awaiting_fix",
		nextAttemptAt: 0,
		error: { name: "NonDeterminismError", message: "the code called a different task" },
	},
	stalled: { status: "stalled", reason: "aged_out" },
	cancelled: { status: "cancelled" },
	completed: { status: "completed", output: undefined, definitionOutputCodecApplied: false },
	failed: { status: "failed", cause: "self", error: { name: "Error", message: "boom" } },
};

export const childWorkflowRunInfoFactory = Factory.define<ChildWorkflowRunInfo>(({ sequence }) => ({
	id: `child-run-${sequence}`,
	name: "child-run",
	versionId: "1.0.0",
	inputHash: "hash",
	createdAt: 0,
	parentWorkflowRunRevision: 2,
	parentWorkflowRunSequence: 3,
}));

export const completedSleepFactory = Factory.define<SleepCompleted>(({ sequence }) => ({
	id: `sleep-${sequence}`,
	status: "completed",
	durationMs: 60_000,
	completedAt: 0,
}));

const baseWorkflowRunRecord = (sequence: number): Omit<WorkflowRunRecord, "state"> => ({
	id: `run-${sequence}`,
	name: "workflow",
	versionId: "1.0.0",
	source: "user",
	createdAt: 0,
	revision: 0,
	signalSequence: 0,
	stateTransitionId: "transition",
	inputHash: "hash",
	clientHasherApplied: false,
	clientCodecApplied: false,
	definitionInputCodecApplied: false,
	attempts: 1,
	tasks: {},
	sleeps: {},
	eventsOrWaitTimeouts: {},
	childWorkflowRuns: {},
	terminalChildWorkflowRunSignals: {},
	childWorkflowRunWaitTimeouts: {},
});

export const baseWorkflowRunRecordFactory = Factory.define<Omit<WorkflowRunRecord, "state">>(({ sequence }) =>
	baseWorkflowRunRecord(sequence)
);

export const runningWorkflowRunRecordFactory = Factory.define<WorkflowRunRecord & { state: WorkflowRunStateRunning }>(
	({ sequence }) => ({ ...baseWorkflowRunRecord(sequence), state: { status: "running" } })
);

export const pausedWorkflowRunRecordFactory = Factory.define<WorkflowRunRecord & { state: WorkflowRunStatePaused }>(
	({ sequence }) => ({ ...baseWorkflowRunRecord(sequence), state: { status: "paused" } })
);
