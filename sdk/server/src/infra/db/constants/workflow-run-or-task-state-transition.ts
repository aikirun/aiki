export const WORKFLOW_RUN_OR_TASK_STATE_TRANSITION_TYPES = ["workflow_run", "task"] as const;
export type WorkflowRunOrTaskStateTransitionType = (typeof WORKFLOW_RUN_OR_TASK_STATE_TRANSITION_TYPES)[number];
