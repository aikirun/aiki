import { asNonEmptyArray, isNonEmptyArray, type NonEmptyArray } from "@aikirun/lib/collection/array";
import { NotFoundError } from "@aikirun/lib/error";
import type {
	WorkflowRunRemoveAttributesRequestV1,
	WorkflowRunSetAttributesRequestV1,
} from "@aikirun/types/api/workflow-run";
import type { Attribute, AttributeEntry, AttributeType, AttributeValue } from "@aikirun/types/attribute";

import { type AttributeRejection, AttributesRejectedError } from "../errors";
import type { Repositories, TxRepositories } from "../infra/db/types";
import type {
	WorkflowRunAttributeRowInsert,
	WorkflowRunAttributeWithName,
} from "../infra/db/types/workflow-run-attribute";
import { isValidAttributeName, MAX_ATTRIBUTES_PER_REQUEST, MAX_ATTRIBUTES_PER_RUN } from "../lib/attribute";
import type { NamespaceRequestContext } from "../middleware/context";

const MAX_TEXT_VALUE_LENGTH = 256;

export interface WorkflowRunAttributeServiceDeps {
	repos: Repositories;
}

export const createWorkflowRunAttributeService = ({ repos }: WorkflowRunAttributeServiceDeps) => ({
	async setAttributes(context: NamespaceRequestContext, request: WorkflowRunSetAttributesRequestV1): Promise<void> {
		const { id: runId, attributes } = request;
		if (!isNonEmptyArray(attributes)) {
			await assertRunExists(context, runId, repos);
			return;
		}

		await repos.transaction(async (txRepos) => setAttributesOnExistingRunInTx(context, { runId, attributes }, txRepos));
	},

	async removeAttributes(
		context: NamespaceRequestContext,
		request: WorkflowRunRemoveAttributesRequestV1
	): Promise<void> {
		const { namespaceId } = context;
		const { id: runId, names } = request;
		await assertRunExists(context, runId, repos);
		if (!isNonEmptyArray(names)) {
			return;
		}

		const validNames = names.filter(isValidAttributeName);
		const definitions = isNonEmptyArray(validNames)
			? await repos.attributeDefinition.listByNames(namespaceId, validNames)
			: [];
		const definedNames = new Set(definitions.map(({ name }) => name));
		const missingNames = names.filter((name) => !definedNames.has(name));
		if (missingNames.length > 0) {
			throw new NotFoundError(`Attributes not found: ${missingNames.join(", ")}`);
		}

		const definitionIds = asNonEmptyArray(definitions.map(({ id }) => id));
		await repos.workflowRunAttribute.deleteByDefinitionIds(namespaceId, {
			workflowRunId: runId,
			attributeDefinitionIds: definitionIds,
		});
	},

	async getAttributes(context: NamespaceRequestContext, runId: string): Promise<Attribute[]> {
		await assertRunExists(context, runId, repos);
		const rows = await repos.workflowRunAttribute.listByWorkflowRunId(context.namespaceId, runId);
		return rows.map(toAttribute);
	},
});

export type WorkflowRunAttributeService = ReturnType<typeof createWorkflowRunAttributeService>;

export async function setAttributesOnNewRunInTx(
	context: NamespaceRequestContext,
	{ runId, attributes }: { runId: string; attributes: NonEmptyArray<AttributeEntry> },
	txRepos: TxRepositories
): Promise<void> {
	const rows = await validateAndBuildAttributeRowsInTx(context, attributes, txRepos);
	await txRepos.workflowRunAttribute.upsert(context.namespaceId, { workflowRunId: runId, entries: rows });
}

async function setAttributesOnExistingRunInTx(
	context: NamespaceRequestContext,
	{ runId, attributes }: { runId: string; attributes: NonEmptyArray<AttributeEntry> },
	txRepos: TxRepositories
): Promise<void> {
	const { namespaceId } = context;
	// Locks the run so that another request setting attributes on it waits. Otherwise both could
	// count the run's attributes before either adds one, and together take it past the maximum.
	const run = await txRepos.workflowRun.getById({ namespaceId, id: runId }, { lock: "no key update" });
	if (!run) {
		throw new NotFoundError(`Workflow run not found: ${runId}`);
	}

	const rows = await validateAndBuildAttributeRowsInTx(context, attributes, txRepos);

	const currentAttributes = await txRepos.workflowRunAttribute.listByWorkflowRunId(namespaceId, runId);
	const combinedNames = new Set([...currentAttributes, ...attributes].map(({ name }) => name));
	if (combinedNames.size > MAX_ATTRIBUTES_PER_RUN) {
		throw new AttributesRejectedError([
			{ reason: "too_many_on_run", count: combinedNames.size, maxCount: MAX_ATTRIBUTES_PER_RUN },
		]);
	}

	await txRepos.workflowRunAttribute.upsert(namespaceId, { workflowRunId: runId, entries: rows });
}

async function validateAndBuildAttributeRowsInTx(
	{ namespaceId }: NamespaceRequestContext,
	attributes: NonEmptyArray<AttributeEntry>,
	txRepos: TxRepositories
): Promise<NonEmptyArray<WorkflowRunAttributeRowInsert>> {
	if (attributes.length > MAX_ATTRIBUTES_PER_REQUEST) {
		throw new AttributesRejectedError([
			{ reason: "too_many_in_request", count: attributes.length, maxCount: MAX_ATTRIBUTES_PER_REQUEST },
		]);
	}

	const validNames = attributes.map(({ name }) => name).filter(isValidAttributeName);
	const definitions = isNonEmptyArray(validNames)
		? await txRepos.attributeDefinition.listByNames(namespaceId, validNames, { lock: "key share" })
		: [];
	const definitionsByName = new Map(definitions.map((definition) => [definition.name, definition]));

	const rejections: AttributeRejection[] = [];
	const rows: WorkflowRunAttributeRowInsert[] = [];
	const seenNames = new Set<string>();
	for (const { name, value } of attributes) {
		const definition = definitionsByName.get(name);
		if (seenNames.has(name)) {
			rejections.push({ reason: "repeated", name });
		} else if (!definition) {
			rejections.push({ reason: "not_found", name });
		} else if (definition.status === "inactive") {
			rejections.push({ reason: "inactive", name });
		} else if (!isAttributeValue(value)) {
			const valueType = value === null ? "null" : typeof value;
			rejections.push({ reason: "wrong_type", name, definedType: definition.type, valueType });
		} else if (definition.type !== getAttributeValueType(value)) {
			const valueType = getAttributeValueType(value);
			rejections.push({ reason: "wrong_type", name, definedType: definition.type, valueType });
		} else if (typeof value === "string" && value.length > MAX_TEXT_VALUE_LENGTH) {
			rejections.push({ reason: "text_too_long", name, length: value.length, maxLength: MAX_TEXT_VALUE_LENGTH });
		} else if (typeof value === "string" && value.includes("\0")) {
			rejections.push({ reason: "text_contains_nul", name });
		} else {
			rows.push(toWorkflowRunAttributeRow(definition.id, value));
		}
		seenNames.add(name);
	}

	if (rejections.length > 0) {
		throw new AttributesRejectedError(rejections);
	}

	return asNonEmptyArray(rows);
}

async function assertRunExists(
	{ namespaceId }: NamespaceRequestContext,
	runId: string,
	repos: Repositories
): Promise<void> {
	const runExists = await repos.workflowRun.exists(namespaceId, runId);
	if (!runExists) {
		throw new NotFoundError(`Workflow run not found: ${runId}`);
	}
}

function isAttributeValue(value: unknown): value is AttributeValue {
	return typeof value === "string" || typeof value === "boolean";
}

function getAttributeValueType(value: AttributeValue): AttributeType {
	switch (typeof value) {
		case "string":
			return "text";
		case "boolean":
			return "boolean";
		default:
			return value satisfies never;
	}
}

function toWorkflowRunAttributeRow(
	attributeDefinitionId: string,
	value: AttributeValue
): WorkflowRunAttributeRowInsert {
	switch (typeof value) {
		case "string":
			return { attributeDefinitionId, type: "text", textValue: value, booleanValue: null };
		case "boolean":
			return { attributeDefinitionId, type: "boolean", textValue: null, booleanValue: value };
		default:
			return value satisfies never;
	}
}

function toAttribute({ name, type, textValue, booleanValue }: WorkflowRunAttributeWithName): Attribute {
	switch (type) {
		case "text":
			if (textValue === null) {
				throw new Error(`Attribute ${name} has no text value`);
			}
			return { name, type, value: textValue };
		case "boolean":
			if (booleanValue === null) {
				throw new Error(`Attribute ${name} has no boolean value`);
			}
			return { name, type, value: booleanValue };
		default:
			return type satisfies never;
	}
}
