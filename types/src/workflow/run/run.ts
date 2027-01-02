import type { DurationObject } from "@aikirun/lib/duration";
import type { RetryStrategy } from "@aikirun/lib/retry";
import type { SerializableError } from "@aikirun/lib/serializable";

import type { EventInfo, EventWaitTimeout } from "./event";
import type { Sleep } from "./sleep";
import type { OpaquePayload } from "../../payload";
import type { TaskInfo } from "../task";
import type { WorkflowSource } from "../workflow";

export type WorkflowRunId = string & { _brand: "workflow_run_id" };
export type WorkflowRunAddress = string & { _brand: "workflow_run_address" };

export const WORKFLOW_RUN_STATUSES = [
	"scheduled",
	"queued",
	"running",
	"paused",
	"sleeping",
	"awaiting_event",
	"awaiting_retry",
	"awaiting_task_retry",
	"awaiting_child_workflow",
	"awaiting_fix",
	"stalled",
	"cancelled",
	"completed",
	"failed",
] as const;

export type WorkflowRunStatus = (typeof WORKFLOW_RUN_STATUSES)[number];

export const TERMINAL_WORKFLOW_RUN_STATUSES = ["cancelled", "completed", "failed"] as const;
export type TerminalWorkflowRunStatus = (typeof TERMINAL_WORKFLOW_RUN_STATUSES)[number];

export const NON_TERMINAL_WORKFLOW_RUN_STATUSES = WORKFLOW_RUN_STATUSES.filter(
	(status) => !(TERMINAL_WORKFLOW_RUN_STATUSES as unknown as string[]).includes(status)
);
export type NonTerminalWorkflowRunStatus = Exclude<WorkflowRunStatus, TerminalWorkflowRunStatus>;

export function isTerminalWorkflowRunStatus(status: WorkflowRunStatus): status is TerminalWorkflowRunStatus {
	for (const terminalStatus of TERMINAL_WORKFLOW_RUN_STATUSES) {
		if (status === terminalStatus) {
			return true;
		}
	}
	return false;
}

/**
 * The statuses a run can rest at while waiting for something external it to arrive, so a write into
 * one is guarded on the signal sequence.
 */
export type WaitingForSignalWorkflowRunStatus = "awaiting_event" | "awaiting_child_workflow";

/**
 * The statuses in which a run is waiting for a point in time.
 */
export type TimedWorkflowRunStatus =
	| "scheduled"
	| "sleeping"
	| "awaiting_retry"
	| "awaiting_task_retry"
	| "awaiting_event"
	| "awaiting_child_workflow"
	| "awaiting_fix";

export const WORKFLOW_RUN_CONFLICT_POLICIES = ["error", "return_existing"] as const;
export type WorkflowRunConflictPolicy = (typeof WORKFLOW_RUN_CONFLICT_POLICIES)[number];

export interface WorkflowReference {
	id: string;
	conflictPolicy?: WorkflowRunConflictPolicy;
}

export const CLIENT_CODEC_POLICIES = ["apply", "skip"] as const;
export type ClientCodecPolicy = (typeof CLIENT_CODEC_POLICIES)[number];

export interface WorkflowRunOptions {
	retry?: RetryStrategy;
	pool?: string;
	/**
	 * Integer 0 (highest) to 9 (lowest), default 5. Decides which run goes first when several
	 * runs of the same workflow version and pool are due in the same millisecond. A run due earlier
	 * goes first, whatever its priority.
	 */
	priority?: number;
	/**
	 * Whether the client's codec encodes this run's payloads. `"apply"` (the default) encodes them when
	 * the client has a codec; `"skip"` stores every payload this run writes raw. The choice
	 * is run-scoped: it covers the workflow input and output and every task payload written under the run.
	 * A child cannot set `"skip"` when its parent applied the codec — the parent fails with cause
	 * `"self"` (error `ChildWorkflowRunClientCodecSkippedError`) and the start throws
	 * `WorkflowRunFailedError`. Identity hashing is unaffected — the client's hasher still runs.
	 * Because this is a run option, it is hashed into a schedule's definition, so flipping it on an
	 * active schedule does not update that schedule; the next activation creates a twin and the old one
	 * keeps minting under the old policy until deactivated.
	 */
	clientCodecPolicy?: ClientCodecPolicy;
}

export interface WorkflowStartOptions extends WorkflowRunOptions {
	/** How long to wait before the run becomes due. Omit it and the run is due immediately. */
	delay?: DurationObject;
	reference?: WorkflowReference;
}

interface WorkflowRunStateBase {
	status: WorkflowRunStatus;
}

export const WORKFLOW_RUN_SCHEDULED_REASONS = [
	"new",
	"wakeup_early",
	"resumption",
	"event",
	"child_workflow",
	"redelivery",
] as const;
export type WorkflowRunScheduledReason = (typeof WORKFLOW_RUN_SCHEDULED_REASONS)[number];

export function isWorkflowRunScheduledReason(reason: string): reason is WorkflowRunScheduledReason {
	for (const scheduledReason of WORKFLOW_RUN_SCHEDULED_REASONS) {
		if (reason === scheduledReason) {
			return true;
		}
	}
	return false;
}

export interface WorkflowRunStateScheduledBase extends WorkflowRunStateBase {
	status: "scheduled";
	scheduledAt: number;
	reason: WorkflowRunScheduledReason;
}

export interface WorkflowRunStateScheduledByNew extends WorkflowRunStateScheduledBase {
	reason: "new";
}

export interface WorkflowRunStateScheduledByWakeupEarly extends WorkflowRunStateScheduledBase {
	reason: "wakeup_early";
}

export interface WorkflowRunStateScheduledByResume extends WorkflowRunStateScheduledBase {
	reason: "resumption";
}

export interface WorkflowRunStateScheduledByEvent extends WorkflowRunStateScheduledBase {
	reason: "event";
}

export interface WorkflowRunStateScheduledByChildWorkflow extends WorkflowRunStateScheduledBase {
	reason: "child_workflow";
}

export interface WorkflowRunStateScheduledByRedelivery extends WorkflowRunStateScheduledBase {
	reason: "redelivery";
}

export type WorkflowRunStateScheduled =
	| WorkflowRunStateScheduledByNew
	| WorkflowRunStateScheduledByWakeupEarly
	| WorkflowRunStateScheduledByResume
	| WorkflowRunStateScheduledByEvent
	| WorkflowRunStateScheduledByChildWorkflow
	| WorkflowRunStateScheduledByRedelivery;

export const WORKFLOW_RUN_QUEUED_REASON = [
	"new",
	"retry",
	"task_retry",
	"wakeup",
	"wakeup_early",
	"resumption",
	"event",
	"event_wait_timeout",
	"child_workflow",
	"child_workflow_wait_timeout",
	"recovery",
	"redelivery",
	"recheck",
] as const;
export type WorkflowRunQueuedReason = (typeof WORKFLOW_RUN_QUEUED_REASON)[number];

export interface WorkflowRunStateQueued extends WorkflowRunStateBase {
	status: "queued";
	reason: WorkflowRunQueuedReason;
}

export interface WorkflowRunStateRunning extends WorkflowRunStateBase {
	status: "running";
}

export interface WorkflowRunStatePaused extends WorkflowRunStateBase {
	status: "paused";
}

export interface WorkflowRunStateSleeping extends WorkflowRunStateBase {
	status: "sleeping";
	durationMs: number;
	wakeupAt: number;
}

export interface WorkflowRunStateAwaitingEvent extends WorkflowRunStateBase {
	status: "awaiting_event";
	eventName: string;
	timeoutAt?: number;
}

export const WORKFLOW_RUN_FAILURE_CAUSE = ["task", "child_workflow", "self"] as const;
export type WorkflowRunFailureCause = (typeof WORKFLOW_RUN_FAILURE_CAUSE)[number];

export interface WorkflowRunStateAwaitingRetryBase extends WorkflowRunStateBase {
	status: "awaiting_retry";
	cause: WorkflowRunFailureCause;
	nextAttemptAt: number;
}

export interface WorkflowRunStateAwaitingRetryCausedByTask extends WorkflowRunStateAwaitingRetryBase {
	cause: "task";
	taskId: string;
}

export interface WorkflowRunStateAwaitingRetryCausedByChildWorkflow extends WorkflowRunStateAwaitingRetryBase {
	cause: "child_workflow";
	childWorkflowRunId: string;
}

export interface WorkflowRunStateAwaitingRetryCausedBySelf extends WorkflowRunStateAwaitingRetryBase {
	cause: "self";
	error: SerializableError;
}

export type WorkflowRunStateAwaitingRetry =
	| WorkflowRunStateAwaitingRetryCausedByTask
	| WorkflowRunStateAwaitingRetryCausedByChildWorkflow
	| WorkflowRunStateAwaitingRetryCausedBySelf;

export interface WorkflowRunStateAwaitingTaskRetry extends WorkflowRunStateBase {
	status: "awaiting_task_retry";
	nextAttemptAt: number;
}

export interface WorkflowRunStateAwaitingChildWorkflow extends WorkflowRunStateBase {
	status: "awaiting_child_workflow";
	childWorkflowRunId: string;
	timeoutAt?: number;
}

export interface WorkflowRunStateAwaitingFix extends WorkflowRunStateBase {
	status: "awaiting_fix";
	nextAttemptAt: number;
	error: SerializableError;
}

export const WORKFLOW_RUN_STALLED_REASONS = ["aged_out", "awaiting_fix_aged_out"] as const;
export type WorkflowRunStalledReason = (typeof WORKFLOW_RUN_STALLED_REASONS)[number];

interface WorkflowRunStateStalledBase extends WorkflowRunStateBase {
	status: "stalled";
	reason: WorkflowRunStalledReason;
}

export interface WorkflowRunStateStalledByAgedOut extends WorkflowRunStateStalledBase {
	reason: "aged_out";
}

export interface WorkflowRunStateStalledByAwaitingFixAgedOut extends WorkflowRunStateStalledBase {
	reason: "awaiting_fix_aged_out";
	error: SerializableError;
}

export type WorkflowRunStateStalled = WorkflowRunStateStalledByAgedOut | WorkflowRunStateStalledByAwaitingFixAgedOut;

export interface WorkflowRunStateCancelled extends WorkflowRunStateBase {
	status: "cancelled";
	explanation?: string;
}

export interface WorkflowRunStateCompleted extends WorkflowRunStateBase {
	status: "completed";
	output?: OpaquePayload;
	/**
	 * Whether the definition output codec was applied to `output`.
	 */
	definitionOutputCodecApplied: boolean;
}

interface WorkflowRunStateFailedBase extends WorkflowRunStateBase {
	status: "failed";
	cause: WorkflowRunFailureCause;
}

export interface WorkflowRunStateFailedByTask extends WorkflowRunStateFailedBase {
	cause: "task";
	taskId: string;
}

export interface WorkflowRunStateFailedByChildWorkflow extends WorkflowRunStateFailedBase {
	cause: "child_workflow";
	childWorkflowRunId: string;
}

export interface WorkflowRunStateFailedBySelf extends WorkflowRunStateFailedBase {
	cause: "self";
	error: SerializableError;
}

export type WorkflowRunStateFailed =
	| WorkflowRunStateFailedByTask
	| WorkflowRunStateFailedByChildWorkflow
	| WorkflowRunStateFailedBySelf;

export type WorkflowRunStateInComplete =
	| WorkflowRunStateScheduled
	| WorkflowRunStateQueued
	| WorkflowRunStateRunning
	| WorkflowRunStatePaused
	| WorkflowRunStateSleeping
	| WorkflowRunStateAwaitingEvent
	| WorkflowRunStateAwaitingRetry
	| WorkflowRunStateAwaitingTaskRetry
	| WorkflowRunStateAwaitingChildWorkflow
	| WorkflowRunStateAwaitingFix
	| WorkflowRunStateStalled
	| WorkflowRunStateCancelled
	| WorkflowRunStateFailed;

export type WorkflowRunState = WorkflowRunStateInComplete | WorkflowRunStateCompleted;

export type TerminalWorkflowRunState = Extract<WorkflowRunState, { status: "cancelled" | "completed" | "failed" }>;

export interface WorkflowRunRecord {
	id: string;
	name: string;
	versionId: string;
	source: WorkflowSource;
	createdAt: number;
	revision: number;
	signalSequence: number;
	stateTransitionId: string;
	input?: OpaquePayload;
	inputHash: string;
	clientHasherApplied: boolean;
	clientCodecApplied: boolean;
	/**
	 * Whether the definition input codec was applied to `input`.
	 */
	definitionInputCodecApplied: boolean;
	referenceId?: string;
	options?: WorkflowRunOptions;
	attempts: number;
	state: WorkflowRunState;
	// TODO:
	// for workflows with a large number of tasks/sleeps/eventsOrWaitTimeouts/childWorkflowRuns,
	// prefetching all results might be problematic.
	// Instead we might explore on-demand loading.
	// A hybrid approach is also possible, where we pre-fetch a chunk and load other chunks on demand
	tasks: Record<string, TaskInfo[]>;
	sleeps: Record<string, Sleep[]>;
	eventsOrWaitTimeouts: Record<string, (EventInfo | EventWaitTimeout)[]>;
	childWorkflowRuns: Record<string, ChildWorkflowRunInfo[]>;
	terminalChildWorkflowRunSignals: Record<string, TerminalChildWorkflowRunSignal>;
	childWorkflowRunWaitTimeouts: Record<string, ChildWorkflowRunWaitTimeout[]>;
	parentWorkflowRunId?: string;
	scheduleId?: string;
}

export interface ChildWorkflowRunInfo {
	id: string;
	name: string;
	versionId: string;
	inputHash: string;
	referenceId?: string;
	createdAt: number;
	parentWorkflowRunRevision: number;
	parentWorkflowRunSequence: number;
}

export interface TerminalChildWorkflowRunSignal {
	state: TerminalWorkflowRunState;
}

export interface ChildWorkflowRunWaitTimeout {
	timedOutAt: number;
}
