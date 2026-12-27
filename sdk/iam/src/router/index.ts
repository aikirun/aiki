import { createApiKeyRouter } from "./api-key-router";
import { organizationAuthedRouterImplementer } from "./implementer";
import { createNamespaceRouter } from "./namespace-router";
import type { ApiKeyService } from "../service/api-key-service";
import type { NamespaceService } from "../service/namespace-service";

export interface OrganizationAuthedRouterDeps {
	apiKeyService: ApiKeyService;
	namespaceService: NamespaceService;
}

export function createOrganizationAuthedRouter(deps: OrganizationAuthedRouterDeps) {
	return organizationAuthedRouterImplementer.router({
		apiKey: createApiKeyRouter(deps.apiKeyService, deps.namespaceService),
		namespace: createNamespaceRouter(deps.namespaceService),
	});
}
