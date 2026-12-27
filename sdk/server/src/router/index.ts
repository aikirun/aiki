import { createAttributeRouter } from "./attribute-router";
import { createIdentityRouter } from "./identity-router";
import { namespaceAuthedRouterImplementer, publicImplementer } from "./implementer";
import { createScheduleRouter } from "./schedule-router";
import { createTaskRouter } from "./task-router";
import { createWorkflowRouter } from "./workflow-router";
import { createWorkflowRunRouter, type WorkflowRunRouterDeps } from "./workflow-run-router";
import type { AttributeService } from "../service/attribute-service";
import type { ScheduleService } from "../service/schedule-service";
import type { TaskStateMachine } from "../service/state-machine/task-state-machine";
import type { TaskService } from "../service/task-service";
import type { WorkflowService } from "../service/workflow-service";

export function createPublicRouter() {
	return publicImplementer.router({});
}

export interface NamespaceAuthedRouterDeps extends WorkflowRunRouterDeps {
	attributeService: AttributeService;
	scheduleService: ScheduleService;
	taskService: TaskService;
	taskStateMachine: TaskStateMachine;
	workflowService: WorkflowService;
}

export function createNamespaceAuthedRouter(deps: NamespaceAuthedRouterDeps) {
	return namespaceAuthedRouterImplementer.router({
		attribute: createAttributeRouter(deps.attributeService),
		identity: createIdentityRouter(),
		schedule: createScheduleRouter(deps.scheduleService),
		task: createTaskRouter({
			taskService: deps.taskService,
			taskStateMachine: deps.taskStateMachine,
		}),
		workflow: createWorkflowRouter(deps.workflowService),
		workflowRun: createWorkflowRunRouter({
			eventService: deps.eventService,
			workflowRunService: deps.workflowRunService,
			workflowRunAttributeService: deps.workflowRunAttributeService,
			workflowRunStateMachine: deps.workflowRunStateMachine,
			workflowRunOutboxService: deps.workflowRunOutboxService,
		}),
	});
}
