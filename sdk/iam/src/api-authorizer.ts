import { UnauthorizedError } from "@aikirun/lib/error";
import type { ApiAuthorizer, CreateApiAuthorizer, IamContext } from "@aikirun/types/iam";
import type { CreateCache } from "@aikirun/types/infra/cache";
import type { CreateDatabase } from "@aikirun/types/infra/db";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { OrganizationId } from "@aikirun/types/organization";

import type { AuthService } from "./auth";
import { createRepos } from "./infra/db/repo";
import { reportPendingMigrations } from "./pending-migrations";
import { type ApiKeyAuthorizationInfo, createApiKeyService } from "./service/api-key-service";

export interface ApiAuthorizerParams {
	db: CreateDatabase;
	cache?: CreateCache;
	secret: string;
	baseURL: string;
	trustedOrigins: string[];
}

export interface ApiAuthorizerKeyParams {
	db: CreateDatabase;
	cache?: CreateCache;
}

export interface ApiAuthorizerSessionParams {
	db: CreateDatabase;
	secret: string;
	baseURL: string;
	trustedOrigins: string[];
}

const BEARER_PREFIX = "Bearer ";

function extractBearerToken(headers: Headers): string | null {
	const authHeader = headers.get("authorization");
	if (authHeader?.startsWith(BEARER_PREFIX)) {
		return authHeader.slice(BEARER_PREFIX.length);
	}
	return null;
}

function createApiKeyAuthorizer(params: ApiAuthorizerKeyParams, { logger }: IamContext): ApiAuthorizer {
	let authorizer: ApiAuthorizer | undefined;
	let createAuthorizerPromise: Promise<ApiAuthorizer> | undefined;

	return (request: Request) => {
		if (authorizer) {
			return authorizer(request);
		}
		return (async () => {
			createAuthorizerPromise ??= (async () => {
				const db = await params.db();

				reportPendingMigrations(db, logger);

				const repos = await createRepos(db);
				const apiKeyService = createApiKeyService({
					repos,
					cache: params.cache?.<ApiKeyAuthorizationInfo>({
						logger: logger.child({ "aiki.subComponent": "cache-api-key-auth" }),
						keyPrefix: "api_key:",
					}),
				});

				return async (request: Request) => {
					const apiKey = extractBearerToken(request.headers);
					if (!apiKey) {
						throw new UnauthorizedError("Invalid API key");
					}

					const result = await apiKeyService.verify(apiKey);
					if (!result) {
						throw new UnauthorizedError("Invalid API key");
					}

					return {
						organizationId: result.organizationId as OrganizationId,
						namespaceId: result.namespaceId as NamespaceId,
					};
				};
			})();
			authorizer = await createAuthorizerPromise;
			return authorizer(request);
		})();
	};
}

function key(params: ApiAuthorizerKeyParams): CreateApiAuthorizer {
	return (context) => createApiKeyAuthorizer(params, context);
}

function createSessionAuthorizer(params: ApiAuthorizerSessionParams, { logger }: IamContext): ApiAuthorizer {
	let authorizer: ApiAuthorizer | undefined;
	let createAuthorizerPromise: Promise<ApiAuthorizer> | undefined;

	return (request: Request) => {
		if (authorizer) {
			return authorizer(request);
		}
		return (async () => {
			createAuthorizerPromise ??= (async () => {
				const [{ createAuthService }, db] = await Promise.all([import("./auth"), params.db()]);

				reportPendingMigrations(db, logger);

				const authService: AuthService = await createAuthService({
					db,
					logger: logger.child({ "aiki.subComponent": "session-auth" }),
					baseURL: params.baseURL,
					secret: params.secret,
					trustedOrigins: params.trustedOrigins,
				});

				return async (request: Request) => {
					const session = await authService.api.getSession({ headers: request.headers });
					if (!session?.session) {
						throw new UnauthorizedError("Not authenticated");
					}

					const activeOrganizationId = session.session.activeOrganizationId;
					if (!activeOrganizationId) {
						throw new UnauthorizedError("No active organization selected");
					}

					const activeNamespaceId = session.session.activeTeamId;
					if (!activeNamespaceId) {
						throw new UnauthorizedError("No active namespace selected");
					}

					return {
						organizationId: activeOrganizationId as OrganizationId,
						namespaceId: activeNamespaceId as NamespaceId,
						userId: session.session.userId,
					};
				};
			})();
			authorizer = await createAuthorizerPromise;
			return authorizer(request);
		})();
	};
}

function session(params: ApiAuthorizerSessionParams): CreateApiAuthorizer {
	return (context) => createSessionAuthorizer(params, context);
}

function apiAuthorizerFn(params: ApiAuthorizerParams): CreateApiAuthorizer {
	return (context): ApiAuthorizer => {
		const apiKeyAuthorizer = createApiKeyAuthorizer({ db: params.db, cache: params.cache }, context);
		const sessionAuthorizer = createSessionAuthorizer(
			{
				db: params.db,
				secret: params.secret,
				baseURL: params.baseURL,
				trustedOrigins: params.trustedOrigins,
			},
			context
		);

		return async (request) => {
			const hasBearer = request.headers.get("authorization")?.startsWith(BEARER_PREFIX);
			return hasBearer ? apiKeyAuthorizer(request) : sessionAuthorizer(request);
		};
	};
}

export const apiAuthorizer = Object.assign(apiAuthorizerFn, { key, session });
