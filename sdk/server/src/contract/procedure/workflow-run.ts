import type { Equal, ExpectTrue } from "@aikirun/lib/testing/expect";
import type {
	WorkflowRunApi,
	WorkflowRunCancelByIdsRequestV1,
	WorkflowRunCancelByIdsResponseV1,
	WorkflowRunClaimReadyRequestV1,
	WorkflowRunClaimReadyResponseV1,
	WorkflowRunCreateRequestV1,
	WorkflowRunCreateResponseV1,
	WorkflowRunGetAttributesRequestV1,
	WorkflowRunGetAttributesResponseV1,
	WorkflowRunGetByIdRequestV1,
	WorkflowRunGetByIdResponseV1,
	WorkflowRunGetByReferenceIdRequestV1,
	WorkflowRunGetByReferenceIdResponseV1,
	WorkflowRunGetStateRequestV1,
	WorkflowRunGetStateResponseV1,
	WorkflowRunHasTerminatedRequestV1,
	WorkflowRunHasTerminatedResponseV1,
	WorkflowRunListChildRunsRequestV1,
	WorkflowRunListChildRunsResponseV1,
	WorkflowRunListRequestV1,
	WorkflowRunListResponseV1,
	WorkflowRunListTransitionsRequestV1,
	WorkflowRunListTransitionsResponseV1,
	WorkflowRunMulticastEventByReferenceRequestV1,
	WorkflowRunMulticastEventRequestV1,
	WorkflowRunMulticastEventResponseV1,
	WorkflowRunRefreshClaimRequestV1,
	WorkflowRunRemoveAttributesRequestV1,
	WorkflowRunSendEventRequestV1,
	WorkflowRunSetAttributesRequestV1,
	WorkflowRunTransitionStateRequestV1,
	WorkflowRunTransitionStateResponseV1,
} from "@aikirun/types/api/workflow-run";
import { oc } from "@orpc/contract";
import { type } from "arktype";

import type { ContractProcedure, ContractProcedureToApi } from "./helper";
import { attributeEntriesSchema, attributeNamesSchema, attributeSchema } from "../schema/attribute";
import { inputHashSchema } from "../schema/hash";
import { opaquePayloadSchema } from "../schema/payload";
import {
	taskStateTransitionSchema,
	workflowRunStateTransitionSchema,
	workflowRunTransitionListCursorSchema,
} from "../schema/state-transition";
import { workflowSourceSchema } from "../schema/workflow";
import {
	cancelByIdsRequestSchema,
	cancelByIdsResponseSchema,
	listChildRunsRequestSchema,
	listChildRunsResponseSchema,
	multicastEventResponseSchema,
	workflowRunRecordSchema,
	workflowRunStateAwaitingChildWorkflowSchema,
	workflowRunStateAwaitingEventSchema,
	workflowRunStateAwaitingRetrySchema,
	workflowRunStateAwaitingTaskRetrySchema,
	workflowRunStateCancelledSchema,
	workflowRunStateCompletedSchema,
	workflowRunStateFailedSchema,
	workflowRunStatePausedSchema,
	workflowRunStateRunningSchema,
	workflowRunStateScheduledRequestPessimisticSchema,
	workflowRunStateSchema,
	workflowRunStateSleepingSchema,
	workflowRunStatusSchema,
	workflowStartOptionsSchema,
} from "../schema/workflow-run";

const listV1: ContractProcedure<WorkflowRunListRequestV1, WorkflowRunListResponseV1> = oc
	.input(
		type({
			"limit?": "number.integer > 0 | undefined",
			"offset?": "number.integer >= 0 | undefined",
			"filters?": {
				"id?": "string > 0 | undefined",
				"scheduleId?": "string > 0 | undefined",
				"status?": workflowRunStatusSchema.array(),
				"workflow?": type({
					name: "string > 0",
					source: workflowSourceSchema,
				})
					.or({
						name: "string > 0",
						source: workflowSourceSchema,
						versionId: "string > 0",
					})
					.or({
						name: "string > 0",
						source: workflowSourceSchema,
						versionId: "string > 0",
						referenceId: "string > 0",
					}),
				"attributes?": attributeEntriesSchema,
			},
			"sort?": {
				order: "'asc' | 'desc'",
			},
		})
	)
	.output(
		type({
			runs: type({
				id: "string > 0",
				name: "string > 0",
				versionId: "string > 0",
				createdAt: "number > 0",
				status: workflowRunStatusSchema,
				"referenceId?": "string > 0 | undefined",
				"taskCounts?": type({
					completed: "number.integer >= 0",
					running: "number.integer >= 0",
					failed: "number.integer >= 0",
					awaiting_retry: "number.integer >= 0",
					discarded: "number.integer >= 0",
				}).or("undefined"),
			}).array(),
			total: "number.integer >= 0",
		})
	);

const getByIdV1: ContractProcedure<WorkflowRunGetByIdRequestV1, WorkflowRunGetByIdResponseV1> = oc
	.input(
		type({
			id: "string > 0",
			"workflow?": type({ name: "string > 0", versionId: "string > 0" }).or("undefined"),
		})
	)
	.output(
		type({
			run: workflowRunRecordSchema,
		})
	);

const getByReferenceIdV1: ContractProcedure<
	WorkflowRunGetByReferenceIdRequestV1,
	WorkflowRunGetByReferenceIdResponseV1
> = oc
	.input(
		type({
			name: "string > 0",
			versionId: "string > 0",
			referenceId: "string > 0",
		})
	)
	.output(
		type({
			run: workflowRunRecordSchema,
		})
	);

const getStateV1: ContractProcedure<WorkflowRunGetStateRequestV1, WorkflowRunGetStateResponseV1> = oc
	.input(
		type({
			id: "string > 0",
		})
	)
	.output(
		type({
			state: workflowRunStateSchema,
		})
	);

const createV1: ContractProcedure<WorkflowRunCreateRequestV1, WorkflowRunCreateResponseV1> = oc
	.input(
		type({
			name: "string > 0",
			versionId: "string > 0",
			"input?": opaquePayloadSchema,
			inputHash: inputHashSchema,
			clientHasherApplied: "boolean",
			clientCodecApplied: "boolean",
			definitionInputCodecApplied: "boolean = false",
			"parent?": type({
				workflowRunId: "string > 0",
				expectedRevision: "number.integer >= 0",
				sequence: "number.integer > 0",
			}).or("undefined"),
			"attributes?": attributeEntriesSchema.or("undefined"),
			"options?": workflowStartOptionsSchema.onDeepUndeclaredKey("reject"),
		})
	)
	.output(
		type({
			id: "string > 0",
		})
	);

const transitionStateV1: ContractProcedure<WorkflowRunTransitionStateRequestV1, WorkflowRunTransitionStateResponseV1> =
	oc
		.input(
			type({
				type: "'optimistic'",
				id: "string > 0",
				expectedRevision: "number.integer >= 0",
			})
				.and(
					type({
						state: workflowRunStateRunningSchema
							.or(
								workflowRunStateSleepingSchema
									.omit("wakeupAt")
									.and({ durationMs: "0 < number.integer <= 315360000000" }) // max of 10 years
							)
							.or(
								workflowRunStateAwaitingRetrySchema.omit("nextAttemptAt").and({ nextAttemptInMs: "number.integer > 0" })
							)
							.or(workflowRunStateAwaitingTaskRetrySchema.omit("nextAttemptAt"))
							.or(
								workflowRunStateCompletedSchema
									.omit("output", "definitionOutputCodecApplied")
									.and({ "output?": opaquePayloadSchema, definitionOutputCodecApplied: "boolean = false" })
							)
							.or(workflowRunStateFailedSchema),
					}).or({
						expectedSignalSequence: "number.integer >= 0",
						state: workflowRunStateAwaitingEventSchema
							.omit("timeoutAt")
							.and({ "timeoutInMs?": "number.integer > 0 | undefined" })
							.or(
								workflowRunStateAwaitingChildWorkflowSchema
									.omit("timeoutAt")
									.and({ "timeoutInMs?": "number.integer > 0 | undefined" })
							),
					})
				)
				.or(
					type({
						type: "'pessimistic'",
						id: "string > 0",
						state: workflowRunStateScheduledRequestPessimisticSchema
							.or(workflowRunStatePausedSchema)
							.or(workflowRunStateCancelledSchema),
					})
				)
		)
		.output(
			type({
				revision: "number.integer >= 0",
				state: workflowRunStateSchema,
				attempts: "number.integer >= 0",
			})
		);

const listTransitionsV1: ContractProcedure<WorkflowRunListTransitionsRequestV1, WorkflowRunListTransitionsResponseV1> =
	oc
		.input(
			type({
				id: "string > 0",
				"limit?": "number.integer > 0 | undefined",
				"cursor?": workflowRunTransitionListCursorSchema.or("undefined"),
				"sort?": {
					order: "'asc' | 'desc'",
				},
			})
		)
		.output(
			type({
				transitions: workflowRunStateTransitionSchema.or(taskStateTransitionSchema).array(),
				"nextCursor?": workflowRunTransitionListCursorSchema.or("undefined"),
			})
		);

const sendEventV1: ContractProcedure<WorkflowRunSendEventRequestV1, void> = oc
	.input(
		type({
			id: "string > 0",
			eventName: "string > 0",
			"data?": opaquePayloadSchema,
			clientCodecApplied: "boolean",
			"options?": {
				"reference?": { id: "string > 0" },
			},
		})
	)
	.output(type("undefined"));

const multicastEventV1: ContractProcedure<WorkflowRunMulticastEventRequestV1, WorkflowRunMulticastEventResponseV1> = oc
	.input(
		type({
			ids: type("string > 0").array().atLeastLength(1).atMostLength(10),
			eventName: "string > 0",
			"data?": opaquePayloadSchema,
			clientCodecApplied: "boolean",
			"options?": {
				"reference?": { id: "string > 0" },
			},
		})
	)
	.output(multicastEventResponseSchema);

const multicastEventByReferenceV1: ContractProcedure<
	WorkflowRunMulticastEventByReferenceRequestV1,
	WorkflowRunMulticastEventResponseV1
> = oc
	.input(
		type({
			references: type({
				name: "string > 0",
				versionId: "string > 0",
				referenceId: "string > 0",
			})
				.array()
				.atLeastLength(1)
				.atMostLength(10),
			eventName: "string > 0",
			"data?": opaquePayloadSchema,
			clientCodecApplied: "boolean",
			"options?": {
				"reference?": { id: "string > 0" },
			},
		})
	)
	.output(multicastEventResponseSchema);

const listChildRunsV1: ContractProcedure<WorkflowRunListChildRunsRequestV1, WorkflowRunListChildRunsResponseV1> = oc
	.input(listChildRunsRequestSchema)
	.output(listChildRunsResponseSchema);

const cancelByIdsV1: ContractProcedure<WorkflowRunCancelByIdsRequestV1, WorkflowRunCancelByIdsResponseV1> = oc
	.input(cancelByIdsRequestSchema)
	.output(cancelByIdsResponseSchema);

const claimReadyV1: ContractProcedure<WorkflowRunClaimReadyRequestV1, WorkflowRunClaimReadyResponseV1> = oc
	.input(
		type({
			workflows: type({
				source: workflowSourceSchema,
				name: "string > 0",
				versionId: "string > 0",
			})
				.array()
				.atLeastLength(1),
			"pools?": type("string > 0").array().or("undefined"),
			limit: "number.integer > 0",
		})
	)
	.output(
		type({
			runs: type({ id: "string > 0" }).array(),
		})
	);

const refreshClaimV1: ContractProcedure<WorkflowRunRefreshClaimRequestV1, void> = oc
	.input(
		type({
			id: "string > 0",
		})
	)
	.output(type("undefined"));

const hasTerminatedV1: ContractProcedure<WorkflowRunHasTerminatedRequestV1, WorkflowRunHasTerminatedResponseV1> = oc
	.input(
		type({
			id: "string > 0",
		})
	)
	.output(
		type({
			terminated: "boolean",
		})
	);

const setAttributesV1: ContractProcedure<WorkflowRunSetAttributesRequestV1, void> = oc
	.input(type({ id: "string > 0", attributes: attributeEntriesSchema }))
	.output(type("undefined"));

const removeAttributesV1: ContractProcedure<WorkflowRunRemoveAttributesRequestV1, void> = oc
	.input(type({ id: "string > 0", names: attributeNamesSchema }))
	.output(type("undefined"));

const getAttributesV1: ContractProcedure<WorkflowRunGetAttributesRequestV1, WorkflowRunGetAttributesResponseV1> = oc
	.input(type({ id: "string > 0" }))
	.output(type({ attributes: attributeSchema.array() }));

export const workflowRunContract = {
	listV1,
	getByIdV1,
	getByReferenceIdV1,
	getStateV1,
	createV1,
	transitionStateV1,
	listTransitionsV1,
	sendEventV1,
	multicastEventV1,
	multicastEventByReferenceV1,
	listChildRunsV1,
	cancelByIdsV1,
	claimReadyV1,
	refreshClaimV1,
	hasTerminatedV1,
	setAttributesV1,
	removeAttributesV1,
	getAttributesV1,
};

export type WorkflowRunContract = typeof workflowRunContract;

type _ContractSatisfiesApi = ExpectTrue<Equal<ContractProcedureToApi<WorkflowRunContract>, WorkflowRunApi>>;
