import type { AttributeActivateEntry } from "@aikirun/types/api/attribute";

import type { Repositories } from "../../infra/db/types";
import type { NamespaceRequestContext } from "../../middleware/context";
import { createAttributeService } from "../../service/attribute-service";
import { namespaceRequestContextFactory } from "../data-factory/middleware/context";

export interface SeedAttributeDeps {
	repos: Repositories;
	namespaceRequestContext?: NamespaceRequestContext;
}

export async function seedActiveAttribute(deps: SeedAttributeDeps, entry: AttributeActivateEntry) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();

	const attributeService = createAttributeService({ repos });
	await attributeService.activateAttributes(namespaceRequestContext, { attributes: [entry] });

	return getAttributeDefinition(repos, namespaceRequestContext, entry.name);
}

export async function seedInactiveAttribute(deps: SeedAttributeDeps, entry: AttributeActivateEntry) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	await seedActiveAttribute({ repos, namespaceRequestContext }, entry);

	const attributeService = createAttributeService({ repos });
	await attributeService.deactivateAttribute(namespaceRequestContext, entry.name);

	return getAttributeDefinition(repos, namespaceRequestContext, entry.name);
}

async function getAttributeDefinition(repos: Repositories, { namespaceId }: NamespaceRequestContext, name: string) {
	const definition = await repos.attributeDefinition.getByName(namespaceId, name);
	if (!definition) {
		throw new Error(`Attribute not found: ${name}`);
	}
	return definition;
}
