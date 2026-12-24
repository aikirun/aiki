import { createAttributeRouter } from "./attribute";
import { createIdentityRouter } from "./identity";
import { namespaceAuthedRouterImplementer, publicImplementer } from "./implementer";
import { createScheduleRouter } from "./schedule";
import { createTaskRouter } from "./task";
import { createWorkflowRouter } from "./workflow";
import { createWorkflowRunRouter, type WorkflowRunRouterDeps } from "./workflow-run";
import type { AttributeService } from "../service/attribute";
import type { ScheduleService } from "../service/schedule";
import type { TaskStateMachine } from "../service/state-machine/task";
import type { TaskService } from "../service/task";
import type { WorkflowService } from "../service/workflow";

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
