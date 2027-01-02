import type { DistributiveOmit, OptionalProp } from "@aikirun/lib/object";

import type { Attribute, AttributeEntry } from "../attribute";
import type { Hash } from "../infra/hasher";
import type { OpaquePayload } from "../payload";
import type { WorkflowSource } from "../workflow";
import type {
	TerminalWorkflowRunStatus,
	TimedWorkflowRunStatus,
	WaitingForSignalWorkflowRunStatus,
	WorkflowRunRecord,
	WorkflowRunState,
	WorkflowRunStateAwaitingChildWorkflow,
	WorkflowRunStateAwaitingEvent,
	WorkflowRunStateAwaitingFix,
	WorkflowRunStateAwaitingRetry,
	WorkflowRunStateAwaitingTaskRetry,
	WorkflowRunStateCancelled,
	WorkflowRunStateCompleted,
	WorkflowRunStatePaused,
	WorkflowRunStateScheduled,
	WorkflowRunStateSleeping,
	WorkflowRunStatus,
	WorkflowStartOptions,
} from "../workflow/run";
import type { EventMulticastResult, EventSendOptions } from "../workflow/run/event";
import type { TaskStateTransition, WorkflowRunStateTransition } from "../workflow/state-transition";

export interface WorkflowRunApi {
	listV1: (_: WorkflowRunListRequestV1) => Promise<WorkflowRunListResponseV1>;
	getByIdV1: (_: WorkflowRunGetByIdRequestV1) => Promise<WorkflowRunGetByIdResponseV1>;
	getByReferenceIdV1: (_: WorkflowRunGetByReferenceIdRequestV1) => Promise<WorkflowRunGetByReferenceIdResponseV1>;
	getStateV1: (_: WorkflowRunGetStateRequestV1) => Promise<WorkflowRunGetStateResponseV1>;
	createV1: (_: WorkflowRunCreateRequestV1) => Promise<WorkflowRunCreateResponseV1>;
	transitionStateV1: (_: WorkflowRunTransitionStateRequestV1) => Promise<WorkflowRunTransitionStateResponseV1>;
	listTransitionsV1: (_: WorkflowRunListTransitionsRequestV1) => Promise<WorkflowRunListTransitionsResponseV1>;
	sendEventV1: (_: WorkflowRunSendEventRequestV1) => Promise<void>;
	multicastEventV1: (_: WorkflowRunMulticastEventRequestV1) => Promise<WorkflowRunMulticastEventResponseV1>;
	multicastEventByReferenceV1: (
		_: WorkflowRunMulticastEventByReferenceRequestV1
	) => Promise<WorkflowRunMulticastEventResponseV1>;
	listChildRunsV1: (_: WorkflowRunListChildRunsRequestV1) => Promise<WorkflowRunListChildRunsResponseV1>;
	cancelByIdsV1: (_: WorkflowRunCancelByIdsRequestV1) => Promise<WorkflowRunCancelByIdsResponseV1>;
	claimReadyV1: (_: WorkflowRunClaimReadyRequestV1) => Promise<WorkflowRunClaimReadyResponseV1>;
	refreshClaimV1: (_: WorkflowRunRefreshClaimRequestV1) => Promise<void>;
	hasTerminatedV1: (_: WorkflowRunHasTerminatedRequestV1) => Promise<WorkflowRunHasTerminatedResponseV1>;
	setAttributesV1: (_: WorkflowRunSetAttributesRequestV1) => Promise<void>;
	removeAttributesV1: (_: WorkflowRunRemoveAttributesRequestV1) => Promise<void>;
	getAttributesV1: (_: WorkflowRunGetAttributesRequestV1) => Promise<WorkflowRunGetAttributesResponseV1>;
}

export interface WorkflowRunListCursor {
	id: string;
}

export interface WorkflowRunListRequestV1 {
	limit?: number;
	cursor?: WorkflowRunListCursor;
	filters?: WorkflowRunListFilters;
	sort?: {
		order: "asc" | "desc";
	};
}

export type WorkflowRunListFilters =
	| { id: string }
	| { workflow: { name: string; source: WorkflowSource; versionId: string; referenceId: string } }
	| { workflow: { name: string; source: WorkflowSource; versionId: string }; status?: WorkflowRunStatus }
	| { scheduleId: string; status?: WorkflowRunStatus }
	| { attribute: AttributeEntry; status?: TerminalWorkflowRunStatus }
	| { status?: WorkflowRunStatus };

export interface WorkflowRunListItem {
	id: string;
	name: string;
	versionId: string;
	createdAt: number;
	status: WorkflowRunStatus;
	referenceId?: string;
}

export interface WorkflowRunListResponseV1 {
	runs: WorkflowRunListItem[];
	nextCursor?: WorkflowRunListCursor;
}

export interface WorkflowRunGetByIdRequestV1 {
	id: string;
	workflow?: {
		name: string;
		versionId: string;
	};
}

export interface WorkflowRunGetByIdResponseV1 {
	run: WorkflowRunRecord;
}

export interface WorkflowRunReference {
	name: string;
	versionId: string;
	referenceId: string;
}

export type WorkflowRunGetByReferenceIdRequestV1 = WorkflowRunReference;

export interface WorkflowRunGetByReferenceIdResponseV1 {
	run: WorkflowRunRecord;
}

export interface WorkflowRunGetStateRequestV1 {
	id: string;
}

export interface WorkflowRunGetStateResponseV1 {
	state: WorkflowRunState;
}

export interface WorkflowRunCreateRequestV1 {
	name: string;
	versionId: string;
	input?: OpaquePayload;
	inputHash: Hash;
	clientHasherApplied: boolean;
	clientCodecApplied: boolean;
	definitionInputCodecApplied?: boolean;
	parent?: {
		workflowRunId: string;
		expectedRevision: number;
		sequence: number;
	};
	attributes?: AttributeEntry[];
	options?: WorkflowStartOptions;
}

export interface WorkflowRunCreateResponseV1 {
	id: string;
}

export type WorkflowRunStateScheduledRequest = DistributiveOmit<WorkflowRunStateScheduled, "scheduledAt"> & {
	scheduledInMs: number;
};

export type WorkflowRunStateSleepingRequest = Omit<WorkflowRunStateSleeping, "wakeupAt">;

export type WorkflowRunStateAwaitingEventRequest = Omit<WorkflowRunStateAwaitingEvent, "timeoutAt"> & {
	timeoutInMs?: number;
};

export type WorkflowRunStateAwaitingRetryRequest = DistributiveOmit<WorkflowRunStateAwaitingRetry, "nextAttemptAt"> & {
	nextAttemptInMs: number;
};

export type WorkflowRunStateAwaitingTaskRetryRequest = Omit<WorkflowRunStateAwaitingTaskRetry, "nextAttemptAt">;

export type WorkflowRunStateAwaitingChildWorkflowRequest = Omit<WorkflowRunStateAwaitingChildWorkflow, "timeoutAt"> & {
	timeoutInMs?: number;
};

export type WorkflowRunStateAwaitingFixRequest = Omit<WorkflowRunStateAwaitingFix, "nextAttemptAt">;

export type WorkflowRunStateCompletedRequest = OptionalProp<WorkflowRunStateCompleted, "definitionOutputCodecApplied">;

export type WorkflowRunStateRequest =
	| Exclude<WorkflowRunState, { status: TimedWorkflowRunStatus | "queued" | "completed" }>
	| WorkflowRunStateScheduledRequest
	| WorkflowRunStateSleepingRequest
	| WorkflowRunStateAwaitingEventRequest
	| WorkflowRunStateAwaitingRetryRequest
	| WorkflowRunStateAwaitingTaskRetryRequest
	| WorkflowRunStateAwaitingChildWorkflowRequest
	| WorkflowRunStateAwaitingFixRequest
	| WorkflowRunStateCompletedRequest;

type WorkflowRunStateRequestOptimistic = Exclude<
	WorkflowRunStateRequest,
	{ status: "scheduled" | "paused" | "stalled" | "cancelled" }
>;

type WorkflowRunStateRequestPessimistic =
	| Extract<WorkflowRunStateScheduledRequest, { reason: "wakeup_early" | "resumption" | "redelivery" }>
	| WorkflowRunStatePaused
	| WorkflowRunStateCancelled;

export type WorkflowRunTransitionStateRequestOptimistic = {
	type: "optimistic";
	id: string;
	expectedRevision: number;
} & (
	| {
			state: Extract<WorkflowRunStateRequestOptimistic, { status: WaitingForSignalWorkflowRunStatus }>;
			expectedSignalSequence: number;
	  }
	| {
			state: Exclude<WorkflowRunStateRequestOptimistic, { status: WaitingForSignalWorkflowRunStatus }>;
	  }
);

export interface WorkflowRunTransitionStateRequestPessimistic {
	type: "pessimistic";
	id: string;
	state: WorkflowRunStateRequestPessimistic;
}

export type WorkflowRunTransitionStateRequestV1 =
	| WorkflowRunTransitionStateRequestOptimistic
	| WorkflowRunTransitionStateRequestPessimistic;

export interface WorkflowRunTransitionStateResponseV1 {
	revision: number;
	state: WorkflowRunState;
	attempts: number;
}

export interface WorkflowRunTransitionListCursor {
	id: string;
}

export interface WorkflowRunListTransitionsRequestV1 {
	id: string;
	limit?: number;
	cursor?: WorkflowRunTransitionListCursor;
	sort?: {
		order: "asc" | "desc";
	};
}

export interface WorkflowRunListTransitionsResponseV1 {
	transitions: (WorkflowRunStateTransition | TaskStateTransition)[];
	nextCursor?: WorkflowRunTransitionListCursor;
}

export interface WorkflowRunSendEventRequestV1 {
	id: string;
	eventName: string;
	data?: OpaquePayload;
	clientCodecApplied: boolean;
	options?: EventSendOptions;
}

export interface WorkflowRunMulticastEventRequestV1 {
	ids: string[];
	eventName: string;
	data?: OpaquePayload;
	clientCodecApplied: boolean;
	options?: EventSendOptions;
}

export interface WorkflowRunMulticastEventByReferenceRequestV1 {
	references: WorkflowRunReference[];
	eventName: string;
	data?: OpaquePayload;
	clientCodecApplied: boolean;
	options?: EventSendOptions;
}

export type WorkflowRunMulticastEventResponseV1 = EventMulticastResult;

export interface WorkflowRunListChildRunsRequestV1 {
	id: string;
	childRunStatus?: WorkflowRunStatus[];
}

export interface WorkflowRunListChildRunsResponseV1 {
	runs: Array<{ id: string; options?: { pool?: string } }>;
}

export interface WorkflowRunCancelByIdsRequestV1 {
	ids: string[];
}

export interface WorkflowRunCancelByIdsResponseV1 {
	cancelledIds: string[];
}

export interface WorkflowRunClaimReadyRequestV1 {
	workflows: Array<{ source: WorkflowSource; name: string; versionId: string }>;
	pools?: string[];
	limit: number;
}

export interface WorkflowRunClaimReadyResponseV1 {
	runs: Array<{ id: string }>;
}

export interface WorkflowRunRefreshClaimRequestV1 {
	id: string;
}

export interface WorkflowRunHasTerminatedRequestV1 {
	id: string;
}

export interface WorkflowRunHasTerminatedResponseV1 {
	terminated: boolean;
}

export interface WorkflowRunSetAttributesRequestV1 {
	id: string;
	attributes: AttributeEntry[];
}

export interface WorkflowRunRemoveAttributesRequestV1 {
	id: string;
	names: string[];
}

export interface WorkflowRunGetAttributesRequestV1 {
	id: string;
}

export interface WorkflowRunGetAttributesResponseV1 {
	attributes: Attribute[];
}
