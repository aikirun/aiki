import type { ScheduleListCursor, ScheduleListRequestV1 } from "@aikirun/types/api/schedule";
import type { WorkflowListRequestV1, WorkflowListVersionsRequestV1 } from "@aikirun/types/api/workflow";
import type {
	WorkflowRunListCursor,
	WorkflowRunListRequestV1,
	WorkflowRunListTransitionsRequestV1,
	WorkflowRunTransitionListCursor,
} from "@aikirun/types/api/workflow-run";
import type { TaskInfo } from "@aikirun/types/workflow/task";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { namespaceAuthedClient, organizationAuthedClient } from "./client";

export function useWorkflows(params: WorkflowListRequestV1 = { source: "user" }) {
	return useQuery({
		queryKey: ["workflows", params],
		queryFn: () => namespaceAuthedClient.workflow.listV1(params),
		placeholderData: keepPreviousData,
	});
}

export function useWorkflowVersions(
	name: string,
	params: Omit<WorkflowListVersionsRequestV1, "name"> = { source: "user" }
) {
	return useQuery({
		queryKey: ["workflow-versions", name, params],
		queryFn: () => namespaceAuthedClient.workflow.listVersionsV1({ name, ...params }),
		enabled: !!name,
	});
}

export function useWorkflowRuns(params: Omit<WorkflowRunListRequestV1, "cursor">, options = { enabled: true }) {
	return useInfiniteQuery({
		queryKey: ["workflow-runs", params],
		queryFn: ({ pageParam }: { pageParam: WorkflowRunListCursor | undefined }) => {
			const request: WorkflowRunListRequestV1 = { ...params };
			if (pageParam) {
				request.cursor = pageParam;
			}
			return namespaceAuthedClient.workflowRun.listV1(request);
		},
		initialPageParam: undefined,
		getNextPageParam: (lastPage) => lastPage.nextCursor,
		enabled: options.enabled,
		placeholderData: options.enabled ? keepPreviousData : undefined,
	});
}

export function useWorkflowRun(
	id: string,
	options?: {
		refetchInterval?:
			| number
			| false
			| ((query: {
					state: { data?: Awaited<ReturnType<typeof namespaceAuthedClient.workflowRun.getByIdV1>> };
			  }) => number | false);
	}
) {
	return useQuery({
		queryKey: ["workflow-run", id],
		queryFn: () => namespaceAuthedClient.workflowRun.getByIdV1({ id }),
		enabled: !!id,
		refetchInterval: options?.refetchInterval,
	});
}

export function useWorkflowRunAttributes(id: string, options?: { refetchInterval?: number | false }) {
	return useQuery({
		queryKey: ["workflow-run-attributes", id],
		queryFn: () => namespaceAuthedClient.workflowRun.getAttributesV1({ id }),
		enabled: !!id,
		refetchInterval: options?.refetchInterval,
	});
}

// The task's status and attempts from the polled run record are part of the key:
// every task transition that changes anything visible changes at least one of them,
// so a poll that observes a change refetches the detail, and an unchanged task
// never refetches.
export function useTask(task: TaskInfo) {
	return useQuery({
		queryKey: ["task", task.id, task.state.status, task.attempts],
		queryFn: () => namespaceAuthedClient.task.getByIdV1({ id: task.id }),
		placeholderData: keepPreviousData,
	});
}

const TRANSITION_PAGE_SIZE = 50;

export function useWorkflowRunTransitions(id: string, options?: { refetchInterval?: number | false }) {
	return useInfiniteQuery({
		queryKey: ["workflow-run-transitions", id],
		queryFn: ({ pageParam }: { pageParam: WorkflowRunTransitionListCursor | undefined }) => {
			const request: WorkflowRunListTransitionsRequestV1 = {
				id,
				limit: TRANSITION_PAGE_SIZE,
				sort: { order: "desc" },
			};
			if (pageParam) {
				request.cursor = pageParam;
			}
			return namespaceAuthedClient.workflowRun.listTransitionsV1(request);
		},
		initialPageParam: undefined,
		getNextPageParam: (lastPage) => lastPage.nextCursor,
		enabled: !!id,
		refetchInterval: options?.refetchInterval,
	});
}

export function useSchedules(params: Omit<ScheduleListRequestV1, "cursor">, options = { enabled: true }) {
	return useInfiniteQuery({
		queryKey: ["schedules", params],
		queryFn: ({ pageParam }: { pageParam: ScheduleListCursor | undefined }) => {
			const request: ScheduleListRequestV1 = { ...params };
			if (pageParam) {
				request.cursor = pageParam;
			}
			return namespaceAuthedClient.schedule.listV1(request);
		},
		initialPageParam: undefined,
		getNextPageParam: (lastPage) => lastPage.nextCursor,
		enabled: options.enabled,
		placeholderData: options.enabled ? keepPreviousData : undefined,
	});
}

export function useAttributes() {
	return useQuery({
		queryKey: ["attributes"],
		queryFn: () => namespaceAuthedClient.attribute.listV1({}),
	});
}

export function useApiKeys(namespaceId: string) {
	return useQuery({
		queryKey: ["api-keys", namespaceId],
		queryFn: () => organizationAuthedClient.apiKey.listV1({ namespaceId }),
	});
}
