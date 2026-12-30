import { type } from "arktype";

import { taskStateSchema } from "./task";
import { workflowRunStateSchema } from "./workflow-run";

export const workflowRunStateTransitionSchema = type({
	id: "string > 0",
	createdAt: "number > 0",
	type: "'workflow_run'",
	attempt: "number.integer >= 1",
	revision: "number.integer >= 0",
	state: workflowRunStateSchema,
});

export const taskStateTransitionSchema = type({
	id: "string > 0",
	createdAt: "number > 0",
	type: "'task'",
	attempt: "number.integer >= 1",
	revision: "number.integer >= 0",
	sequence: "number.integer >= 0",
	taskId: "string > 0",
	taskState: taskStateSchema,
});

export const workflowRunTransitionListCursorSchema = type({ id: "string > 0" });
