import {
	asConfigProvider,
	type ConfigProvider,
	type CreatePassiveConfigProvider,
	validatedConfigProvider,
} from "@aikirun/lib/config";
import { SENTINEL_ULID } from "@aikirun/lib/id";
import type { Logger } from "@aikirun/lib/logger";
import { merge } from "@aikirun/lib/object";
import type { ApiAuthorizer, Iam, IamContext } from "@aikirun/types/iam";
import type { Database } from "@aikirun/types/infra/db";
import type { CreateTimerPriorityQueue } from "@aikirun/types/infra/timer";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { OrganizationId } from "@aikirun/types/organization";
import { RPCHandler } from "@orpc/server/fetch";

import type { Capabilities } from "./capabilities";
import { defaultServerHandlerConfig, type ServerHandlerConfig, type ServerHandlerConfigOverrides } from "./config";
import { validateServerHandlerConfig } from "./config/handler/schema";
import { createRepos } from "./infra/db/repo";
import { createImminentTimerQueue } from "./infra/timer/imminent-timer-queue";
import { createTimerPriorityQueues } from "./infra/timer/timer-priority-queues";
import { createPublicRequestContext } from "./middleware/context";
import { createNamespaceAuthedRouter } from "./router/index";
import { createAttributeService } from "./service/attribute-service";
import { createEventService } from "./service/event-service";
import { createScheduleService } from "./service/schedule-service";
import { createTaskStateMachine } from "./service/state-machine/task-state-machine";
import { createWorkflowRunStateMachine } from "./service/state-machine/workflow-run-state-machine";
import { createTaskService } from "./service/task-service";
import { createWorkflowRunAttributeService } from "./service/workflow-run-attribute-service";
import { createWorkflowRunOutboxService } from "./service/workflow-run-outbox-service";
import { createWorkflowRunService } from "./service/workflow-run-service";
import { createWorkflowService } from "./service/workflow-service";
import packageJson from "../package.json";

export interface CreateHandlerParams {
	db: Database;
	logger: Logger;
	iam?: Iam;
	timerPriorityQueue?: CreateTimerPriorityQueue;
	config?: ServerHandlerConfigOverrides | CreatePassiveConfigProvider<ServerHandlerConfig>;
}

export async function createHandler(params: CreateHandlerParams) {
	const { logger: loggerParam, iam, config: configParam } = params;
	const repos = await createRepos(params.db);

	const logger = loggerParam.child({ "aiki.component": "server-handler" });

	let configProvider: ConfigProvider<ServerHandlerConfig>;
	if (typeof configParam === "function") {
		configProvider = configParam({ logger: logger.child({ "aiki.subComponent": "config-provider" }) });
	} else {
		const config = merge(defaultServerHandlerConfig, configParam);
		configProvider = asConfigProvider(() => config);
	}
	configProvider = validatedConfigProvider({ provider: configProvider, validate: validateServerHandlerConfig, logger });

	const timerPriorityQueues =
		params.timerPriorityQueue &&
		createTimerPriorityQueues(params.timerPriorityQueue, {
			logger: logger.child({ "aiki.subComponent": "timer-priority-queue" }),
		});
	const imminentRunTimerQueue =
		timerPriorityQueues &&
		createImminentTimerQueue({
			timerPriorityQueue: timerPriorityQueues.runs,
			configProvider: configProvider.scope("imminentRuns"),
			logger,
		});
	const imminentScheduleTimerQueue =
		timerPriorityQueues &&
		createImminentTimerQueue({
			timerPriorityQueue: timerPriorityQueues.schedules,
			configProvider: configProvider.scope("imminentRuns"),
			logger,
		});

	const apiAuthorizer = (iam?.api ?? noopApiAuthorizer)({ logger });
	const dashboardIam = iam?.dashboard?.({ logger });

	const workflowRunStateMachine = createWorkflowRunStateMachine({
		repos,
		configProvider,
		imminentTimerQueue: imminentRunTimerQueue,
	});
	const taskStateMachine = createTaskStateMachine({ repos });
	const workflowRunService = createWorkflowRunService({ repos, imminentTimerQueue: imminentRunTimerQueue });
	const workflowRunAttributeService = createWorkflowRunAttributeService({ repos });
	const workflowService = createWorkflowService({ repos });
	const scheduleService = createScheduleService({ repos, imminentTimerQueue: imminentScheduleTimerQueue });
	const attributeService = createAttributeService({ repos });
	const taskService = createTaskService({ repos });
	const eventService = createEventService({ repos, workflowRunStateMachine });
	const workflowRunOutboxService = createWorkflowRunOutboxService({ repos });

	const namespaceAuthedRouter = createNamespaceAuthedRouter({
		attributeService,
		workflowRunService,
		workflowRunAttributeService,
		workflowRunStateMachine,
		taskStateMachine,
		taskService,
		workflowService,
		scheduleService,
		eventService,
		workflowRunOutboxService,
	});

	const namespaceAuthedHandler = new RPCHandler(namespaceAuthedRouter, {});

	return async (request: Request): Promise<Response> => {
		const pathname = new URL(request.url).pathname;

		if (pathname.startsWith("/api/")) {
			const context = {
				...createPublicRequestContext({ request, logger }),
				authorize: () => apiAuthorizer(request),
			};
			const result = await namespaceAuthedHandler.handle(request, { context, prefix: "/api" });
			return result.response ?? new Response("Not Found", { status: 404 });
		}

		if (pathname.startsWith("/dashboard/")) {
			if (!dashboardIam?.organization) {
				return new Response("Not Found", { status: 404 });
			}
			return dashboardIam.organization(request);
		}

		if (pathname.startsWith("/auth/")) {
			if (!dashboardIam?.authenticator) {
				return new Response("Not Found", { status: 404 });
			}
			return dashboardIam.authenticator(request);
		}

		if (pathname === "/capabilities") {
			if (request.method !== "GET") {
				return new Response("Method Not Allowed", { status: 405 });
			}
			return Response.json({
				version: packageJson.version,
				iam: { dashboard: dashboardIam !== undefined },
			} satisfies Capabilities);
		}

		if (pathname === "/health") {
			if (request.method !== "GET") {
				return new Response("Method Not Allowed", { status: 405 });
			}
			return Response.json({ status: "ok" });
		}

		return new Response("Not Found", { status: 404 });
	};
}

function noopApiAuthorizer(_context: IamContext): ApiAuthorizer {
	return async () => ({
		organizationId: SENTINEL_ULID as OrganizationId,
		namespaceId: SENTINEL_ULID as NamespaceId,
	});
}
