import { namespaceAuthedProcedureImplementer } from "./implementer";
import type { WorkflowService } from "../service/workflow-service";

export function createWorkflowRouter(workflowService: WorkflowService) {
	const os = namespaceAuthedProcedureImplementer.workflow;

	return os.router({
		listV1: os.listV1.handler(async ({ input: request, context }) => {
			return workflowService.listWorkflows(context, request);
		}),

		listVersionsV1: os.listVersionsV1.handler(async ({ input: request, context }) => {
			return workflowService.listWorkflowVersions(context, request);
		}),
	});
}
