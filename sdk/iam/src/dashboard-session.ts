import type { PublicRequestContext } from "@aikirun/lib/context";
import { UnauthorizedError } from "@aikirun/lib/error";
import type {
	CreateDashboardAuthenticator,
	CreateDashboardIam,
	CreateOrganizationDashboardHandler,
	DashboardAuthenticator,
	DashboardIam,
	IamContext,
	OrganizationDashboardHandler,
} from "@aikirun/types/iam";
import type { CreateCache } from "@aikirun/types/infra/cache";
import type { CreateDatabase } from "@aikirun/types/infra/db";
import type { OrganizationId } from "@aikirun/types/organization";
import { RPCHandler } from "@orpc/server/fetch";
import { ulid } from "ulidx";

import type { AuthService } from "./auth";
import type { OrganizationDashboardAuthorization } from "./context";
import { createRepos } from "./infra/db/repo";
import type { OrganizationRepository } from "./infra/db/types/organization";
import { reportPendingMigrations } from "./pending-migrations";
import { createOrganizationAuthedRouter } from "./router/index";
import { type ApiKeyAuthorizationInfo, createApiKeyService } from "./service/api-key-service";
import { createNamespaceService } from "./service/namespace-service";

export interface DashboardSessionIamParams {
	db: CreateDatabase;
	cache?: CreateCache;
	secret: string;
	baseURL: string;
	trustedOrigins: string[];
}

function authService(params: DashboardSessionIamParams, { logger }: IamContext) {
	let authServicePromise: Promise<AuthService> | undefined;
	return (): Promise<AuthService> => {
		authServicePromise ??= (async () => {
			const [{ createAuthService }, db] = await Promise.all([import("./auth"), params.db()]);

			reportPendingMigrations(db, logger);

			return createAuthService({
				db,
				logger: logger.child({ "aiki.subComponent": "session-auth" }),
				baseURL: params.baseURL,
				secret: params.secret,
				trustedOrigins: params.trustedOrigins,
			});
		})();
		return authServicePromise;
	};
}

type GetAuthService = ReturnType<typeof authService>;

async function authorizeOrganizationSession(
	authService: AuthService,
	organizationRepo: OrganizationRepository,
	request: Request
): Promise<OrganizationDashboardAuthorization> {
	const session = await authService.api.getSession({ headers: request.headers });
	if (!session?.session) {
		throw new UnauthorizedError("Not authenticated");
	}

	const activeOrganizationId = session.session.activeOrganizationId;
	if (!activeOrganizationId) {
		throw new UnauthorizedError("No active organization selected");
	}

	const organizationRole = await organizationRepo.getMemberRole(activeOrganizationId, session.session.userId);
	if (!organizationRole) {
		throw new UnauthorizedError("Not a member of this organization");
	}

	return {
		organizationId: activeOrganizationId as OrganizationId,
		userId: session.session.userId,
		sessionId: session.session.id,
		organizationRole,
	};
}

function createAuthenticator(getAuthService: GetAuthService): DashboardAuthenticator {
	let authenticator: DashboardAuthenticator | undefined;
	let createAuthenticatorPromise: Promise<DashboardAuthenticator> | undefined;

	return (request: Request) => {
		if (authenticator) {
			return authenticator(request);
		}
		return (async () => {
			createAuthenticatorPromise ??= (async () => {
				const authService = await getAuthService();
				return (request: Request) => authService.handler(request);
			})();
			authenticator = await createAuthenticatorPromise;
			return authenticator(request);
		})();
	};
}

function authenticator(params: DashboardSessionIamParams): CreateDashboardAuthenticator {
	return (context) => createAuthenticator(authService(params, context));
}

function createOrganizationHandler(
	params: DashboardSessionIamParams,
	{ logger }: IamContext,
	getAuthService: GetAuthService
): OrganizationDashboardHandler {
	let handler: OrganizationDashboardHandler | undefined;
	let createHandlerPromise: Promise<OrganizationDashboardHandler> | undefined;

	return (request: Request) => {
		if (handler) {
			return handler(request);
		}
		return (async () => {
			createHandlerPromise ??= (async () => {
				const db = await params.db();

				reportPendingMigrations(db, logger);

				const repos = await createRepos(db);
				const authService = await getAuthService();
				const apiKeyCache = params.cache?.<ApiKeyAuthorizationInfo>({
					logger: logger.child({ "aiki.subComponent": "cache-api-key-auth" }),
					keyPrefix: "api_key:",
				});
				const apiKeyService = createApiKeyService({ repos, cache: apiKeyCache });
				const namespaceService = createNamespaceService({ repos, apiKeyCache });
				const router = createOrganizationAuthedRouter({ apiKeyService, namespaceService });
				const rpcHandler = new RPCHandler(router, {});

				return async (request: Request): Promise<Response> => {
					const traceId = request.headers.get("x-trace-id") ?? ulid();
					const spanId = ulid();
					const publicContext: PublicRequestContext = {
						type: "request",
						traceId,
						spanId,
						logger: logger.child({
							"aiki.method": request.method,
							"aiki.url": request.url,
							"aiki.traceId": traceId,
							"aiki.spanId": spanId,
						}),
						requestType: "public",
						headers: request.headers,
						method: request.method,
						url: request.url,
					};

					const result = await rpcHandler.handle(request, {
						context: {
							...publicContext,
							authorize: () => authorizeOrganizationSession(authService, repos.organization, request),
						},
						prefix: "/dashboard",
					});
					return result.response ?? new Response("Not Found", { status: 404 });
				};
			})();
			handler = await createHandlerPromise;
			return handler(request);
		})();
	};
}

function organization(params: DashboardSessionIamParams): CreateOrganizationDashboardHandler {
	return (context) => createOrganizationHandler(params, context, authService(params, context));
}

function dashboardSessionIamFn(params: DashboardSessionIamParams): CreateDashboardIam {
	return (context): DashboardIam => {
		const getAuthService = authService(params, context);
		return {
			authenticator: createAuthenticator(getAuthService),
			organization: createOrganizationHandler(params, context, getAuthService),
		};
	};
}

export const dashboardSessionIam = Object.assign(dashboardSessionIamFn, {
	authenticator,
	organization,
});
