import type { AttributeDefinition, AttributeType } from "../attribute";

export interface AttributeApi {
	activateV1: (_: AttributeActivateRequestV1) => Promise<void>;
	deactivateV1: (_: AttributeDeactivateRequestV1) => Promise<void>;
	deleteV1: (_: AttributeDeleteRequestV1) => Promise<void>;
	listV1: (_: AttributeListRequestV1) => Promise<AttributeListResponseV1>;
}

export interface AttributeActivateEntry {
	name: string;
	type: AttributeType;
}

export interface AttributeActivateRequestV1 {
	attributes: AttributeActivateEntry[];
}

export interface AttributeDeactivateRequestV1 {
	name: string;
}

export interface AttributeDeleteRequestV1 {
	name: string;
}

export interface AttributeListCursor {
	name: string;
}

export interface AttributeListRequestV1 {
	limit?: number;
	cursor?: AttributeListCursor;
}

export interface AttributeListResponseV1 {
	attributes: AttributeDefinition[];
	nextCursor?: AttributeListCursor;
}
