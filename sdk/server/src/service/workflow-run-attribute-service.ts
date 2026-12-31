import { asNonEmptyArray, isNonEmptyArray, type NonEmptyArray } from "@aikirun/lib/collection/array";
import { NotFoundError } from "@aikirun/lib/error";
import type {
	WorkflowRunRemoveAttributesRequestV1,
	WorkflowRunSetAttributesRequestV1,
} from "@aikirun/types/api/workflow-run";
import type { Attribute, AttributeEntry } from "@aikirun/types/attribute";
import { isTerminalWorkflowRunStatus } from "@aikirun/types/workflow/run";

import { type AttributeRejection, AttributesRejectedError } from "../errors";
import type { Repositories, TxRepositories } from "../infra/db/types";
import type { WorkflowRunAttributeValues } from "../infra/db/types/workflow-run-attribute";
import {
	type DefinedAttribute,
	getAttributeColumn,
	isValidAttributeName,
	MAX_ATTRIBUTES_PER_REQUEST,
} from "../lib/attribute";
import type { NamespaceRequestContext } from "../middleware/context";

const MAX_STRING_VALUE_LENGTH = 256;

export interface WorkflowRunAttributeServiceDeps {
	repos: Repositories;
}

export const createWorkflowRunAttributeService = ({ repos }: WorkflowRunAttributeServiceDeps) => ({
	async setAttributes(context: NamespaceRequestContext, request: WorkflowRunSetAttributesRequestV1): Promise<void> {
		const { id: runId, attributes } = request;
		await assertRunExists(context, runId, repos);
		if (!isNonEmptyArray(attributes)) {
			return;
		}

		await repos.transaction(async (txRepos) => setAttributesOnRunInTx(context, { runId, attributes }, txRepos));
	},

	async removeAttributes(
		context: NamespaceRequestContext,
		request: WorkflowRunRemoveAttributesRequestV1
	): Promise<void> {
		const { id: runId, names } = request;
		await assertRunExists(context, runId, repos);
		if (!isNonEmptyArray(names)) {
			return;
		}

		await repos.transaction(async (txRepos) => removeAttributesFromRunInTx(context, { runId, names }, txRepos));
	},

	async getAttributes(context: NamespaceRequestContext, runId: string): Promise<Attribute[]> {
		await assertRunExists(context, runId, repos);
		const runAttributes = await repos.workflowRunAttribute.getWithDefinitions(context.namespaceId, runId);
		if (!runAttributes) {
			return [];
		}

		const { values, definitions } = runAttributes;
		const attributes: Attribute[] = [];
		for (const { name, type, columnNumber } of definitions) {
			switch (type) {
				case "string": {
					const value = values[getAttributeColumn(type, columnNumber)];
					if (value !== null) {
						attributes.push({ name, type, value });
					}
					break;
				}
				case "boolean": {
					const value = values[getAttributeColumn(type, columnNumber)];
					if (value !== null) {
						attributes.push({ name, type, value });
					}
					break;
				}
				default:
					return type satisfies never;
			}
		}
		return attributes;
	},
});

export type WorkflowRunAttributeService = ReturnType<typeof createWorkflowRunAttributeService>;

export async function setAttributesOnNewRunInTx(
	context: NamespaceRequestContext,
	{ runId, attributes }: { runId: string; attributes: NonEmptyArray<AttributeEntry> },
	txRepos: TxRepositories
): Promise<void> {
	const values = await getAttributeValuesInTx(context, attributes, txRepos);
	await txRepos.workflowRunAttribute.upsert(context.namespaceId, { workflowRunId: runId, values });
}

async function setAttributesOnRunInTx(
	context: NamespaceRequestContext,
	{ runId, attributes }: { runId: string; attributes: NonEmptyArray<AttributeEntry> },
	txRepos: TxRepositories
): Promise<void> {
	const { namespaceId } = context;
	const values = await getAttributeValuesInTx(context, attributes, txRepos);
	// Without the lock, the run could end after this read, and its attributes would miss the final status.
	const run = await txRepos.workflowRun.getById({ namespaceId, id: runId }, { lock: "share" });
	if (!run) {
		throw new NotFoundError(`Workflow run not found: ${runId}`);
	}
	const terminalWorkflowRunStatus = isTerminalWorkflowRunStatus(run.status) ? run.status : undefined;
	await txRepos.workflowRunAttribute.upsert(namespaceId, { workflowRunId: runId, terminalWorkflowRunStatus, values });
}

async function getAttributeValuesInTx(
	context: NamespaceRequestContext,
	attributes: NonEmptyArray<AttributeEntry>,
	txRepos: TxRepositories
): Promise<Partial<WorkflowRunAttributeValues>> {
	const definedAttributes = await validateAttributes(context, attributes, txRepos, {
		acceptInactive: false,
		lock: "key share",
	});
	const values: Partial<WorkflowRunAttributeValues> = {};
	for (const { type, columnNumber, value } of definedAttributes) {
		switch (type) {
			case "string":
				values[getAttributeColumn(type, columnNumber)] = value;
				break;
			case "boolean":
				values[getAttributeColumn(type, columnNumber)] = value;
				break;
			default:
				return type satisfies never;
		}
	}
	return values;
}

async function removeAttributesFromRunInTx(
	{ namespaceId }: NamespaceRequestContext,
	{ runId, names }: { runId: string; names: NonEmptyArray<string> },
	txRepos: TxRepositories
): Promise<void> {
	const validNames = names.filter(isValidAttributeName);
	// Without the lock, a name could be deleted and its column reused, and this would clear
	// the other name's value.
	const definitions = isNonEmptyArray(validNames)
		? await txRepos.attributeDefinition.listByNames(namespaceId, validNames, { lock: "key share" })
		: [];
	const definedNames = new Set(definitions.map(({ name }) => name));
	const missingNames = names.filter((name) => !definedNames.has(name));
	if (missingNames.length > 0) {
		throw new NotFoundError(`Attributes not found: ${missingNames.join(", ")}`);
	}

	const columns = definitions.map(({ type, columnNumber }) => getAttributeColumn(type, columnNumber));
	await txRepos.workflowRunAttribute.clearColumns(namespaceId, {
		workflowRunId: runId,
		columns: asNonEmptyArray(columns),
	});
}

export async function validateAttributes(
	{ namespaceId }: NamespaceRequestContext,
	attributes: NonEmptyArray<AttributeEntry>,
	repos: Pick<Repositories, "attributeDefinition">,
	options: { acceptInactive: boolean; lock?: "key share" }
): Promise<NonEmptyArray<DefinedAttribute>> {
	if (attributes.length > MAX_ATTRIBUTES_PER_REQUEST) {
		throw new AttributesRejectedError([
			{ reason: "too_many_in_request", count: attributes.length, maxCount: MAX_ATTRIBUTES_PER_REQUEST },
		]);
	}

	const { acceptInactive, lock } = options;
	const validNames = attributes.map(({ name }) => name).filter(isValidAttributeName);
	const definitions = isNonEmptyArray(validNames)
		? await repos.attributeDefinition.listByNames(namespaceId, validNames, { lock })
		: [];
	const definitionByName = new Map(definitions.map((definition) => [definition.name, definition]));

	const rejections: AttributeRejection[] = [];
	const definedAttributes: DefinedAttribute[] = [];
	const seenNames = new Set<string>();
	for (const { name, value } of attributes) {
		const definition = definitionByName.get(name);
		if (seenNames.has(name)) {
			rejections.push({ reason: "repeated", name });
		} else if (!definition) {
			rejections.push({ reason: "not_found", name });
		} else if (definition.status === "inactive" && !acceptInactive) {
			rejections.push({ reason: "inactive", name });
		} else {
			const { id: definitionId, type, columnNumber } = definition;
			switch (type) {
				case "string":
					if (typeof value !== "string") {
						rejections.push({ reason: "wrong_type", name, definedType: type, valueType: describeValueType(value) });
					} else if (value.length > MAX_STRING_VALUE_LENGTH) {
						rejections.push({
							reason: "string_too_long",
							name,
							length: value.length,
							maxLength: MAX_STRING_VALUE_LENGTH,
						});
					} else if (value.includes("\0")) {
						rejections.push({ reason: "string_contains_nul", name });
					} else {
						definedAttributes.push({ definitionId, name, type, columnNumber, value });
					}
					break;
				case "boolean":
					if (typeof value !== "boolean") {
						rejections.push({ reason: "wrong_type", name, definedType: type, valueType: describeValueType(value) });
					} else {
						definedAttributes.push({ definitionId, name, type, columnNumber, value });
					}
					break;
				default:
					return type satisfies never;
			}
		}
		seenNames.add(name);
	}

	if (rejections.length > 0) {
		throw new AttributesRejectedError(rejections);
	}

	return asNonEmptyArray(definedAttributes);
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

function describeValueType(value: unknown): string {
	return value === null ? "null" : typeof value;
}
