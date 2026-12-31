import type { Equal, ExpectTrue } from "@aikirun/lib/testing/expect";
import type {
	WorkflowApi,
	WorkflowListRequestV1,
	WorkflowListResponseV1,
	WorkflowListVersionsRequestV1,
	WorkflowListVersionsResponseV1,
} from "@aikirun/types/api/workflow";
import { oc } from "@orpc/contract";
import { type } from "arktype";

import type { ContractProcedure, ContractProcedureToApi } from "./helper";
import { workflowListCursorSchema, workflowSourceSchema, workflowVersionListCursorSchema } from "../schema/workflow";

const listV1: ContractProcedure<WorkflowListRequestV1, WorkflowListResponseV1> = oc
	.input(
		// Undeclared keys are refused. A list that ignored a key would still answer: an ignored filter returns
		// every row, and an ignored paging key returns the first page again.
		type({
			source: workflowSourceSchema,
			"limit?": "number.integer > 0 | undefined",
			"cursor?": workflowListCursorSchema.or("undefined"),
			"namePrefix?": "string > 0 | undefined",
		}).onUndeclaredKey("reject")
	)
	.output(
		type({
			workflows: type({
				name: "string > 0",
				source: workflowSourceSchema,
			}).array(),
			"nextCursor?": workflowListCursorSchema.or("undefined"),
		})
	);

const listVersionsV1: ContractProcedure<WorkflowListVersionsRequestV1, WorkflowListVersionsResponseV1> = oc
	.input(
		// Undeclared keys are refused. A list that ignored a key would still answer: an ignored filter returns
		// every row, and an ignored paging key returns the first page again.
		type({
			name: "string > 0",
			source: workflowSourceSchema,
			"limit?": "number.integer > 0 | undefined",
			"cursor?": workflowVersionListCursorSchema.or("undefined"),
		}).onUndeclaredKey("reject")
	)
	.output(
		type({
			versions: type({
				versionId: "string > 0",
			}).array(),
			"nextCursor?": workflowVersionListCursorSchema.or("undefined"),
		})
	);

export const workflowContract = {
	listV1,
	listVersionsV1,
};

export type WorkflowContract = typeof workflowContract;

type _ContractSatisfiesApi = ExpectTrue<Equal<ContractProcedureToApi<WorkflowContract>, WorkflowApi>>;
