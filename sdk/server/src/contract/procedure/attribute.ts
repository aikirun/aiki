import type { Equal, ExpectTrue } from "@aikirun/lib/testing/expect";
import type {
	AttributeActivateRequestV1,
	AttributeApi,
	AttributeDeactivateRequestV1,
	AttributeDeleteRequestV1,
	AttributeListRequestV1,
	AttributeListResponseV1,
} from "@aikirun/types/api/attribute";
import { oc } from "@orpc/contract";
import { type } from "arktype";

import type { ContractProcedure, ContractProcedureToApi } from "./helper";
import {
	attributeActivateEntriesSchema,
	attributeDefinitionSchema,
	attributeListCursorSchema,
} from "../schema/attribute";

const activateV1: ContractProcedure<AttributeActivateRequestV1, void> = oc
	.input(type({ attributes: attributeActivateEntriesSchema }))
	.output(type("undefined"));

const deactivateV1: ContractProcedure<AttributeDeactivateRequestV1, void> = oc
	.input(type({ name: "string > 0" }))
	.output(type("undefined"));

const deleteV1: ContractProcedure<AttributeDeleteRequestV1, void> = oc
	.input(type({ name: "string > 0" }))
	.output(type("undefined"));

const listV1: ContractProcedure<AttributeListRequestV1, AttributeListResponseV1> = oc
	.input(
		type({
			"limit?": "number.integer > 0 | undefined",
			"cursor?": attributeListCursorSchema.or("undefined"),
		})
	)
	.output(
		type({
			attributes: attributeDefinitionSchema.array(),
			"nextCursor?": attributeListCursorSchema.or("undefined"),
		})
	);

export const attributeContract = {
	activateV1,
	deactivateV1,
	deleteV1,
	listV1,
};

export type AttributeContract = typeof attributeContract;

type _ContractSatisfiesApi = ExpectTrue<Equal<ContractProcedureToApi<AttributeContract>, AttributeApi>>;
