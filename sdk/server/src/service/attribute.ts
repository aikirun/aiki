import { asNonEmptyArray, isNonEmptyArray, type NonEmptyArray } from "@aikirun/lib/collection/array";
import { NotFoundError } from "@aikirun/lib/error";
import type {
	AttributeActivateEntry,
	AttributeActivateRequestV1,
	AttributeListRequestV1,
	AttributeListResponseV1,
} from "@aikirun/types/api/attribute";
import { ATTRIBUTE_TYPES, type AttributeType } from "@aikirun/types/attribute";
import { ulid } from "ulidx";

import {
	AttributeInUseError,
	AttributeLimitExceededError,
	type AttributeLimitExcess,
	type AttributeTypeConflict,
	AttributeTypeConflictError,
} from "../errors";
import type { Repositories, TxRepositories } from "../infra/db/types";
import {
	ATTRIBUTE_COLUMN_POSITIONS,
	ATTRIBUTE_COLUMNS,
	getAttributeColumn,
	isNamedAttributeDefinition,
	isValidAttributeName,
} from "../lib/attribute";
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
		definition.status satisfies "active";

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
		const rows = await repos.attributeDefinition.listNamed(context.namespaceId, { limit: limit + 1, cursor });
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
		asNonEmptyArray(ATTRIBUTE_COLUMN_POSITIONS.map((position) => ({ ...position, id: ulid() })))
	);
	// Activations in a namespace take turns, so read the list only after taking the lock.
	await txRepos.attributeDefinition.lockFirstColumn(namespaceId);
	const definitions = await txRepos.attributeDefinition.list(namespaceId);

	const definitionByName = new Map(
		definitions.filter(isNamedAttributeDefinition).map((definition) => [definition.name, definition])
	);

	const conflicts: AttributeTypeConflict[] = [];
	const newNamesByType: Record<AttributeType, string[]> = { string: [], boolean: [] };
	const entriesToActivate: { id: string; type: AttributeType; columnNumber: number; name: string }[] = [];
	for (const { name, type } of attributeEntries) {
		const definition = definitionByName.get(name);
		if (!definition) {
			newNamesByType[type].push(name);
		} else if (definition.type !== type) {
			conflicts.push({ name, definedType: definition.type, requestedType: type });
		} else if (definition.status === "inactive") {
			entriesToActivate.push({ id: definition.id, type, columnNumber: definition.columnNumber, name });
		} else {
			definition.status satisfies "active";
		}
	}
	if (conflicts.length > 0) {
		throw new AttributeTypeConflictError(conflicts);
	}

	const excesses: AttributeLimitExcess[] = [];
	for (const type of ATTRIBUTE_TYPES) {
		const newNames = newNamesByType[type];
		const freeDefinitionsOfType = definitions.filter(
			(definition) => definition.type === type && definition.name === null
		);
		if (newNames.length > freeDefinitionsOfType.length) {
			excesses.push({
				type,
				names: newNames,
				remainingCount: freeDefinitionsOfType.length,
				maxCount: ATTRIBUTE_COLUMNS[type].length,
			});
		}
		for (const [index, name] of newNames.entries()) {
			const freeDefinition = freeDefinitionsOfType[index];
			if (freeDefinition) {
				entriesToActivate.push({ id: freeDefinition.id, type, columnNumber: freeDefinition.columnNumber, name });
			}
		}
	}
	if (excesses.length > 0) {
		throw new AttributeLimitExceededError(excesses);
	}

	if (isNonEmptyArray(entriesToActivate)) {
		await txRepos.attributeDefinition.activate(namespaceId, entriesToActivate);
	}
}

async function deleteAttributeInTx(
	{ namespaceId }: NamespaceRequestContext,
	name: string,
	txRepos: TxRepositories
): Promise<void> {
	// Without the lock, a run could be given this attribute after the check below. Its value
	// would then show up under the next name that uses the column.
	const definition = await txRepos.attributeDefinition.getByName(namespaceId, name, { lock: "update" });
	if (!definition) {
		throw new NotFoundError(`Attribute not found: ${name}`);
	}
	const column = getAttributeColumn(definition.type, definition.columnNumber);
	if (await txRepos.workflowRunAttribute.isColumnInUse(namespaceId, column)) {
		throw new AttributeInUseError(name);
	}

	await txRepos.attributeDefinition.releaseColumnByName(namespaceId, name);
}
