import type { WorkflowRunId } from "@aikirun/types/workflow/run";

import { namespaceAuthedProcedureImplementer } from "./implementer";
import type { EventService } from "../service/event-service";
import type { WorkflowRunStateMachine } from "../service/state-machine/workflow-run-state-machine";
import type { WorkflowRunAttributeService } from "../service/workflow-run-attribute-service";
import type { WorkflowRunOutboxService } from "../service/workflow-run-outbox-service";
import type { WorkflowRunService } from "../service/workflow-run-service";

export interface WorkflowRunRouterDeps {
	eventService: EventService;
	workflowRunService: WorkflowRunService;
	workflowRunAttributeService: WorkflowRunAttributeService;
	workflowRunStateMachine: WorkflowRunStateMachine;
	workflowRunOutboxService: WorkflowRunOutboxService;
}

export function createWorkflowRunRouter(deps: WorkflowRunRouterDeps) {
	const os = namespaceAuthedProcedureImplementer.workflowRun;
	const {
		eventService,
		workflowRunService,
		workflowRunAttributeService,
		workflowRunStateMachine,
		workflowRunOutboxService,
	} = deps;

	return os.router({
		listV1: os.listV1.handler(async ({ input: request, context }) => {
			return workflowRunService.listWorkflowRuns(context, request);
		}),

		getByIdV1: os.getByIdV1.handler(async ({ input: request, context }) => {
			return {
				run: await workflowRunService.getWorkflowRunById(context, request.id, request.workflow),
			};
		}),

		getByReferenceIdV1: os.getByReferenceIdV1.handler(async ({ input: request, context }) => {
			return {
				run: await workflowRunService.getWorkflowRunByReferenceId(context, request),
			};
		}),

		getStateV1: os.getStateV1.handler(async ({ input: request, context }) => {
			return {
				state: await workflowRunService.getWorkflowRunState(context, request.id),
			};
		}),

		createV1: os.createV1.handler(async ({ input: request, context }) => {
			return {
				id: await workflowRunService.createWorkflowRun(context, request),
			};
		}),

		transitionStateV1: os.transitionStateV1.handler(async ({ input: request, context }) => {
			return workflowRunStateMachine.transitionState(context, request);
		}),

		listTransitionsV1: os.listTransitionsV1.handler(async ({ input: request, context }) => {
			return workflowRunService.listWorkflowRunTransitions(context, request);
		}),

		sendEventV1: os.sendEventV1.handler(async ({ input: request, context }) => {
			const runId = request.id as WorkflowRunId;
			await eventService.sendEventToWorkflowRun(context, {
				runId,
				eventName: request.eventName,
				data: request.data,
				clientCodecApplied: request.clientCodecApplied,
				reference: request.options?.reference,
			});
		}),

		multicastEventV1: os.multicastEventV1.handler(async ({ input: request, context }) => {
			return eventService.multicastEventToWorkflowRuns(context, {
				runIds: request.ids as WorkflowRunId[],
				eventName: request.eventName,
				data: request.data,
				clientCodecApplied: request.clientCodecApplied,
				reference: request.options?.reference,
			});
		}),

		multicastEventByReferenceV1: os.multicastEventByReferenceV1.handler(async ({ input: request, context }) => {
			const runIds = await workflowRunService.resolveRunIdsByReferences(context, request.references);

			return eventService.multicastEventToWorkflowRuns(context, {
				runIds,
				eventName: request.eventName,
				data: request.data,
				clientCodecApplied: request.clientCodecApplied,
				reference: request.options?.reference,
			});
		}),

		listChildRunsV1: os.listChildRunsV1.handler(async ({ input: request, context }) => {
			return workflowRunService.listChildRuns(context, request);
		}),

		cancelByIdsV1: os.cancelByIdsV1.handler(async ({ input: request, context }) => {
			return workflowRunService.cancelByIds(context, request);
		}),

		claimReadyV1: os.claimReadyV1.handler(async ({ input: request, context }) => {
			return { runs: await workflowRunOutboxService.claimReady(context, request) };
		}),

		refreshClaimV1: os.refreshClaimV1.handler(async ({ input: request, context }) => {
			await workflowRunOutboxService.refreshClaim(context, request.id as WorkflowRunId);
		}),

		hasTerminatedV1: os.hasTerminatedV1.handler(async ({ input: request, context }) => {
			return workflowRunService.hasTerminated(context, request.id);
		}),

		setAttributesV1: os.setAttributesV1.handler(async ({ input: request, context }) => {
			await workflowRunAttributeService.setAttributes(context, request);
		}),

		removeAttributesV1: os.removeAttributesV1.handler(async ({ input: request, context }) => {
			await workflowRunAttributeService.removeAttributes(context, request);
		}),

		getAttributesV1: os.getAttributesV1.handler(async ({ input: request, context }) => {
			return { attributes: await workflowRunAttributeService.getAttributes(context, request.id) };
		}),
	});
}
