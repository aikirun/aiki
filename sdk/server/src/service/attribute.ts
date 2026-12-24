import { asNonEmptyArray, isNonEmptyArray, type NonEmptyArray } from "@aikirun/lib/collection/array";
import { NotFoundError } from "@aikirun/lib/error";
import type {
	AttributeActivateEntry,
	AttributeActivateRequestV1,
	AttributeListRequestV1,
	AttributeListResponseV1,
} from "@aikirun/types/api/attribute";
import { ulid } from "ulidx";

import { AttributeInUseError, type AttributeTypeConflict, AttributeTypeConflictError } from "../errors";
import type { Repositories, TxRepositories } from "../infra/db/types";
import { isValidAttributeName } from "../lib/attribute";
import type { NamespaceRequestContext } from "../middleware/context";

export interface AttributeServiceDeps {
	repos: Repositories;
}

export const createAttributeService = ({ repos }: AttributeServiceDeps) => ({
	async activateAttributes(context: NamespaceRequestContext, request: AttributeActivateRequestV1): Promise<void> {
		const { attributes } = request;
		if (!isNonEmptyArray(attributes)) {
			return;
		}

		await repos.transaction(async (txRepos) => activateAttributesInTx(context, attributes, txRepos));
	},

	async deactivateAttribute(context: NamespaceRequestContext, name: string): Promise<void> {
		if (!isValidAttributeName(name)) {
			throw new NotFoundError(`Attribute not found: ${name}`);
		}

		const definition = await repos.attributeDefinition.getByName(context.namespaceId, name);
		if (!definition) {
			throw new NotFoundError(`Attribute not found: ${name}`);
		}
		if (definition.status === "inactive") {
			return;
		}

		await repos.attributeDefinition.deactivateByName(context.namespaceId, name);
	},

	async deleteAttribute(context: NamespaceRequestContext, name: string): Promise<void> {
		if (!isValidAttributeName(name)) {
			throw new NotFoundError(`Attribute not found: ${name}`);
		}

		await repos.transaction(async (txRepos) => deleteAttributeInTx(context, name, txRepos));
	},

	async listAttributes(
		context: NamespaceRequestContext,
		request: AttributeListRequestV1
	): Promise<AttributeListResponseV1> {
		const { limit = 50, cursor } = request;
		const rows = await repos.attributeDefinition.list(context.namespaceId, { limit: limit + 1, cursor });
		const attributes = rows.slice(0, limit).map(({ name, type, status, createdAt, updatedAt }) => ({
			name,
			type,
			status,
			createdAt,
			updatedAt,
		}));

		const lastAttribute = attributes.at(-1);
		if (rows.length <= limit || lastAttribute === undefined) {
			return { attributes };
		}
		return { attributes, nextCursor: { name: lastAttribute.name } };
	},
});

export type AttributeService = ReturnType<typeof createAttributeService>;

async function activateAttributesInTx(
	{ namespaceId }: NamespaceRequestContext,
	attributeEntries: NonEmptyArray<AttributeActivateEntry>,
	txRepos: TxRepositories
): Promise<void> {
	await txRepos.attributeDefinition.createIfMissing(
		namespaceId,
		asNonEmptyArray(attributeEntries.map(({ name, type }) => ({ id: ulid(), name, type, status: "active" as const })))
	);

	const names = asNonEmptyArray(attributeEntries.map(({ name }) => name));
	const definitions = await txRepos.attributeDefinition.listByNames(namespaceId, names);
	const definitionsByName = new Map(definitions.map((definition) => [definition.name, definition]));

	const conflicts: AttributeTypeConflict[] = [];
	const inactiveIds: string[] = [];
	for (const { name, type } of attributeEntries) {
		const definition = definitionsByName.get(name);
		if (!definition) {
			throw new Error(`Failed to create attribute ${name}`);
		}
		if (definition.type !== type) {
			conflicts.push({ name, definedType: definition.type, requestedType: type });
		} else if (definition.status === "inactive") {
			inactiveIds.push(definition.id);
		}
	}

	if (conflicts.length > 0) {
		throw new AttributeTypeConflictError(conflicts);
	}
	if (isNonEmptyArray(inactiveIds)) {
		await txRepos.attributeDefinition.activate(namespaceId, inactiveIds);
	}
}

async function deleteAttributeInTx(
	{ namespaceId }: NamespaceRequestContext,
	name: string,
	txRepos: TxRepositories
): Promise<void> {
	// Locks the definition so that a concurrent request setting this attribute on a run waits until it is deleted.
	// Otherwise a run could be given the attribute between the check and the delete.
	const definition = await txRepos.attributeDefinition.getByName(namespaceId, name, { lock: "update" });
	if (!definition) {
		throw new NotFoundError(`Attribute not found: ${name}`);
	}
	if (await txRepos.workflowRunAttribute.existsByDefinitionId(namespaceId, definition.id)) {
		throw new AttributeInUseError(name);
	}

	await txRepos.attributeDefinition.deleteByName(namespaceId, name);
}
