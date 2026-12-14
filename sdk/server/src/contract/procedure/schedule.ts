import type { Equal, ExpectTrue } from "@aikirun/lib/testing/expect";
import type {
	ScheduleActivateRequestV1,
	ScheduleActivateResponseV1,
	ScheduleApi,
	ScheduleDeactivateRequestV1,
	ScheduleGetByIdRequestV1,
	ScheduleGetByIdResponseV1,
	ScheduleGetByReferenceIdRequestV1,
	ScheduleGetByReferenceIdResponseV1,
	ScheduleListRequestV1,
	ScheduleListResponseV1,
	SchedulePauseRequestV1,
	ScheduleResumeRequestV1,
} from "@aikirun/types/api/schedule";
import { oc } from "@orpc/contract";
import { type } from "arktype";

import type { ContractProcedure, ContractProcedureToApi } from "./helper";
import { inputHashSchema } from "../schema/hash";
import { opaquePayloadSchema } from "../schema/payload";
import {
	scheduleActivateOptionsSchema,
	scheduleSchema,
	scheduleSpecSchema,
	scheduleStatusSchema,
	scheduleWorkflowFilterSchema,
} from "../schema/schedule";
import { workflowRunOptionsSchema } from "../schema/workflow-run";

const activateV1: ContractProcedure<ScheduleActivateRequestV1, ScheduleActivateResponseV1> = oc
	.input(
		type({
			workflowName: "string > 0",
			workflowVersionId: "string > 0",
			"workflowRunInput?": opaquePayloadSchema,
			workflowRunInputHash: inputHashSchema,
			clientHasherApplied: "boolean",
			clientCodecApplied: "boolean",
			definitionInputCodecApplied: "boolean = false",
			spec: scheduleSpecSchema,
			"options?": scheduleActivateOptionsSchema.or("undefined"),
			"workflowRunOptions?": workflowRunOptionsSchema.or("undefined"),
		}).onDeepUndeclaredKey("reject")
	)
	.output(
		type({
			schedule: scheduleSchema,
		})
	);

const getByIdV1: ContractProcedure<ScheduleGetByIdRequestV1, ScheduleGetByIdResponseV1> = oc
	.input(type({ id: "string > 0" }))
	.output(type({ schedule: scheduleSchema, runCount: "number.integer >= 0" }));

const getByReferenceIdV1: ContractProcedure<ScheduleGetByReferenceIdRequestV1, ScheduleGetByReferenceIdResponseV1> = oc
	.input(type({ referenceId: "string > 0" }))
	.output(type({ schedule: scheduleSchema, runCount: "number.integer >= 0" }));

const listV1: ContractProcedure<ScheduleListRequestV1, ScheduleListResponseV1> = oc
	.input(
		type({
			"limit?": "number.integer > 0 | undefined",
			"offset?": "number.integer >= 0 | undefined",
			"filters?": type({
				"status?": scheduleStatusSchema.array().or("undefined"),
				"id?": "string > 0 | undefined",
				"referenceId?": "string > 0 | undefined",
				"workflows?": scheduleWorkflowFilterSchema.array().or("undefined"),
			}).or("undefined"),
		})
	)
	.output(
		type({
			schedules: type({ schedule: scheduleSchema, runCount: "number.integer >= 0" }).array(),
			total: "number.integer >= 0",
		})
	);

const pauseV1: ContractProcedure<SchedulePauseRequestV1, void> = oc
	.input(type({ id: "string > 0" }))
	.output(type("undefined"));

const resumeV1: ContractProcedure<ScheduleResumeRequestV1, void> = oc
	.input(type({ id: "string > 0" }))
	.output(type("undefined"));

const deactivateV1: ContractProcedure<ScheduleDeactivateRequestV1, void> = oc
	.input(type({ id: "string > 0" }))
	.output(type("undefined"));

export const scheduleContract = {
	activateV1,
	getByIdV1,
	getByReferenceIdV1,
	listV1,
	pauseV1,
	resumeV1,
	deactivateV1,
};

export type ScheduleContract = typeof scheduleContract;

type _ContractSatisfiesApi = ExpectTrue<Equal<ContractProcedureToApi<ScheduleContract>, ScheduleApi>>;
