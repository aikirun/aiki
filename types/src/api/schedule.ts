import type { Hash } from "../infra/hasher";
import type { OpaquePayload } from "../payload";
import type { Schedule, ScheduleActivateOptions, ScheduleSpec, ScheduleStatus } from "../schedule";
import type { WorkflowSource } from "../workflow";
import type { WorkflowRunOptions } from "../workflow/run";

export interface ScheduleApi {
	activateV1: (_: ScheduleActivateRequestV1) => Promise<ScheduleActivateResponseV1>;
	getByIdV1: (_: ScheduleGetByIdRequestV1) => Promise<ScheduleGetByIdResponseV1>;
	getByReferenceIdV1: (_: ScheduleGetByReferenceIdRequestV1) => Promise<ScheduleGetByReferenceIdResponseV1>;
	listV1: (_: ScheduleListRequestV1) => Promise<ScheduleListResponseV1>;
	pauseV1: (_: SchedulePauseRequestV1) => Promise<void>;
	resumeV1: (_: ScheduleResumeRequestV1) => Promise<void>;
	deactivateV1: (_: ScheduleDeactivateRequestV1) => Promise<void>;
}

export interface ScheduleActivateRequestV1 {
	workflowName: string;
	workflowVersionId: string;
	workflowRunInput?: OpaquePayload;
	workflowRunInputHash: Hash;
	clientHasherApplied: boolean;
	clientCodecApplied: boolean;
	definitionInputCodecApplied?: boolean;
	spec: ScheduleSpec;
	options?: ScheduleActivateOptions;
	workflowRunOptions?: WorkflowRunOptions;
}

export interface ScheduleActivateResponseV1 {
	schedule: Schedule;
}

export interface ScheduleGetByIdRequestV1 {
	id: string;
}

export interface ScheduleGetByIdResponseV1 {
	schedule: Schedule;
}

export interface ScheduleGetByReferenceIdRequestV1 {
	referenceId: string;
}

export interface ScheduleGetByReferenceIdResponseV1 {
	schedule: Schedule;
}

export interface ScheduleWorkflowFilter {
	name: string;
	versionId: string;
	source: WorkflowSource;
}

export interface ScheduleListCursor {
	id: string;
}

export interface ScheduleListRequestV1 {
	limit?: number;
	cursor?: ScheduleListCursor;
	filters?: {
		status?: ScheduleStatus;
		id?: string;
		referenceId?: string;
		workflow?: ScheduleWorkflowFilter;
	};
}

export interface ScheduleListResponseV1 {
	schedules: Schedule[];
	nextCursor?: ScheduleListCursor;
}

export interface SchedulePauseRequestV1 {
	id: string;
}

export interface ScheduleResumeRequestV1 {
	id: string;
}

export interface ScheduleDeactivateRequestV1 {
	id: string;
}
