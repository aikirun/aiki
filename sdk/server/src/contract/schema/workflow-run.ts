import { type } from "arktype";

import { attributeEntrySchema } from "./attribute";
import { durationObjectSchema } from "./duration";
import { eventInfoSchema, eventWaitTimeoutSchema } from "./event";
import { opaquePayloadSchema } from "./payload";
import { retryStrategySchema } from "./retry";
import { serializedErrorSchema } from "./serializable";
import { sleepSchema } from "./sleep";
import { taskInfoSchema } from "./task";
import { workflowSourceSchema } from "./workflow";

export const workflowRunStatusSchema = type(
	"'scheduled' | 'queued' | 'running' | 'paused' | 'sleeping' | 'awaiting_event' | 'awaiting_retry' | 'awaiting_task_retry' | 'awaiting_child_workflow' | 'awaiting_fix' | 'stalled' | 'cancelled' | 'failed' | 'completed'"
);

export const terminalWorkflowRunStatusSchema = type("'cancelled' | 'failed' | 'completed'");

const listedWorkflowSchema = type({
	name: "string > 0",
	source: workflowSourceSchema,
	versionId: "string > 0",
});

export const workflowRunListFiltersSchema = type({ id: "string > 0" })
	.onUndeclaredKey("reject")
	.or(
		type({
			workflow: listedWorkflowSchema.and({ referenceId: "string > 0" }).onUndeclaredKey("reject"),
		}).onUndeclaredKey("reject")
	)
	.or(
		type({
			workflow: listedWorkflowSchema.onUndeclaredKey("reject"),
			"status?": workflowRunStatusSchema,
		}).onUndeclaredKey("reject")
	)
	.or(type({ scheduleId: "string > 0", "status?": workflowRunStatusSchema }).onUndeclaredKey("reject"))
	.or(type({ attribute: attributeEntrySchema, "status?": terminalWorkflowRunStatusSchema }).onUndeclaredKey("reject"))
	.or(type({ "status?": workflowRunStatusSchema }).onUndeclaredKey("reject"))
	.configure({
		message: () =>
			"filters must be an id, a workflow with a referenceId, or a status with at most one of workflow, scheduleId and attribute. The status given with an attribute must be completed, failed or cancelled",
	});

const workflowReferenceSchema = type({
	id: "string > 0",
	"conflictPolicy?": "'error' | 'return_existing' | undefined",
});

export const workflowRunOptionsSchema = type({
	"pool?": "string | undefined",
	"retry?": retryStrategySchema,
	"priority?": "0 <= number.integer <= 9 | undefined",
	"clientCodecPolicy?": "'apply' | 'skip' | undefined",
});

export const workflowStartOptionsSchema = workflowRunOptionsSchema.and({
	"reference?": workflowReferenceSchema,
	"delay?": durationObjectSchema,
});

export const workflowRunStateScheduledSchema = type({
	status: "'scheduled'",
	reason: "'new'",
	scheduledAt: "number > 0",
})
	.or({ status: "'scheduled'", reason: "'wakeup_early'", scheduledAt: "number > 0" })
	.or({ status: "'scheduled'", reason: "'resumption'", scheduledAt: "number > 0" })
	.or({ status: "'scheduled'", reason: "'event'", scheduledAt: "number > 0" })
	.or({ status: "'scheduled'", reason: "'child_workflow'", scheduledAt: "number > 0" })
	.or({ status: "'scheduled'", reason: "'redelivery'", scheduledAt: "number > 0" });

const workflowRunQueuedReasonSchema = type(
	"'new' | 'retry' | 'task_retry' | 'wakeup' | 'wakeup_early' | 'resumption' | 'event' | 'event_wait_timeout' | 'child_workflow' | 'child_workflow_wait_timeout' | 'recovery' | 'redelivery' | 'recheck'"
);

export const workflowRunStateQueuedSchema = type({
	status: "'queued'",
	reason: workflowRunQueuedReasonSchema,
});

export const workflowRunStateRunningSchema = type({
	status: "'running'",
});

export const workflowRunStatePausedSchema = type({
	status: "'paused'",
});

export const workflowRunStateSleepingSchema = type({
	status: "'sleeping'",
	durationMs: "number.integer > 0",
	wakeupAt: "number > 0",
});

export const workflowRunStateAwaitingEventSchema = type({
	status: "'awaiting_event'",
	eventName: "string > 0",
	"timeoutAt?": "number | undefined",
});

export const workflowRunStateAwaitingRetrySchema = type({
	status: "'awaiting_retry'",
	cause: "'task'",
	taskId: "string > 0",
	nextAttemptAt: "number > 0",
})
	.or({
		status: "'awaiting_retry'",
		cause: "'child_workflow'",
		childWorkflowRunId: "string > 0",
		nextAttemptAt: "number > 0",
	})
	.or({
		status: "'awaiting_retry'",
		cause: "'self'",
		error: serializedErrorSchema,
		nextAttemptAt: "number > 0",
	});

export const workflowRunStateAwaitingTaskRetrySchema = type({
	status: "'awaiting_task_retry'",
	nextAttemptAt: "number > 0",
});

export const workflowRunStateAwaitingChildWorkflowSchema = type({
	status: "'awaiting_child_workflow'",
	childWorkflowRunId: "string > 0",
	"timeoutAt?": "number > 0 | undefined",
});

export const workflowRunStateAwaitingFixSchema = type({
	status: "'awaiting_fix'",
	nextAttemptAt: "number > 0",
	error: serializedErrorSchema,
});

export const workflowRunStateStalledSchema = type({
	status: "'stalled'",
	reason: "'aged_out'",
}).or({
	status: "'stalled'",
	reason: "'awaiting_fix_aged_out'",
	error: serializedErrorSchema,
});

export const workflowRunStateCancelledSchema = type({
	status: "'cancelled'",
	"explanation?": "string > 0 | undefined",
});

export const workflowRunStateCompletedSchema = type({
	status: "'completed'",
	output: opaquePayloadSchema,
	definitionOutputCodecApplied: "boolean",
});

export const workflowRunStateFailedSchema = type({
	status: "'failed'",
	cause: "'task'",
	taskId: "string > 0",
})
	.or({
		status: "'failed'",
		cause: "'child_workflow'",
		childWorkflowRunId: "string > 0",
	})
	.or({
		status: "'failed'",
		cause: "'self'",
		error: serializedErrorSchema,
	});

export const workflowRunStateSchema = workflowRunStateScheduledSchema
	.or(workflowRunStateQueuedSchema)
	.or(workflowRunStateRunningSchema)
	.or(workflowRunStatePausedSchema)
	.or(workflowRunStateSleepingSchema)
	.or(workflowRunStateAwaitingEventSchema)
	.or(workflowRunStateAwaitingRetrySchema)
	.or(workflowRunStateAwaitingTaskRetrySchema)
	.or(workflowRunStateAwaitingChildWorkflowSchema)
	.or(workflowRunStateAwaitingFixSchema)
	.or(workflowRunStateStalledSchema)
	.or(workflowRunStateCancelledSchema)
	.or(workflowRunStateCompletedSchema)
	.or(workflowRunStateFailedSchema);

export const terminalWorkflowRunStateSchema = workflowRunStateCancelledSchema
	.or(workflowRunStateCompletedSchema)
	.or(workflowRunStateFailedSchema);

const childWorkflowRunInfoSchema = type({
	id: "string > 0",
	name: "string > 0",
	versionId: "string > 0",
	inputHash: "string > 0",
	"referenceId?": "string > 0 | undefined",
	createdAt: "number > 0",
	parentWorkflowRunRevision: "number.integer >= 0",
	parentWorkflowRunSequence: "number.integer >= 0",
});

const terminalChildWorkflowRunSignalSchema = type({
	state: terminalWorkflowRunStateSchema,
});

const childWorkflowRunWaitTimeoutSchema = type({
	timedOutAt: "number > 0",
});

export const workflowRunRecordSchema = type({
	id: "string > 0",
	name: "string > 0",
	versionId: "string > 0",
	source: workflowSourceSchema,
	createdAt: "number > 0",
	revision: "number.integer >= 0",
	signalSequence: "number.integer >= 0",
	stateTransitionId: "string > 0",
	"input?": opaquePayloadSchema,
	inputHash: "string > 0",
	clientHasherApplied: "boolean",
	clientCodecApplied: "boolean",
	definitionInputCodecApplied: "boolean",
	"referenceId?": "string > 0 | undefined",
	"options?": workflowRunOptionsSchema.or("undefined"),
	attempts: "number.integer >= 0",
	state: workflowRunStateSchema,
	tasks: type({ "[string]": taskInfoSchema.array() }),
	sleeps: type({ "[string]": sleepSchema.array() }),
	eventsOrWaitTimeouts: type({ "[string]": eventInfoSchema.or(eventWaitTimeoutSchema).array() }),
	childWorkflowRuns: type({ "[string]": childWorkflowRunInfoSchema.array() }),
	terminalChildWorkflowRunSignals: type({ "[string]": terminalChildWorkflowRunSignalSchema }),
	childWorkflowRunWaitTimeouts: type({ "[string]": childWorkflowRunWaitTimeoutSchema.array() }),
	"parentWorkflowRunId?": "string > 0 | undefined",
});

const workflowRunStateScheduledRequestSchema = workflowRunStateScheduledSchema
	.omit("scheduledAt")
	.and({ scheduledInMs: "number.integer >= 0" });

export const workflowRunStateScheduledRequestPessimisticSchema = workflowRunStateScheduledRequestSchema.extract({
	reason: "'wakeup_early' | 'resumption' | 'redelivery'",
});

export const listChildRunsRequestSchema = type({
	id: "string > 0",
	"childRunStatus?": workflowRunStatusSchema.array(),
});

export const listChildRunsResponseSchema = type({
	runs: type({
		id: "string > 0",
		"options?": type({
			"pool?": "string | undefined",
		}).or("undefined"),
	}).array(),
});

const MAX_RUN_IDS_PER_CANCEL_REQUEST = 100;

export const cancelByIdsRequestSchema = type({
	ids: type("string > 0").array().atLeastLength(1).atMostLength(MAX_RUN_IDS_PER_CANCEL_REQUEST),
});

export const cancelByIdsResponseSchema = type({
	cancelledIds: type("string > 0").array(),
});

export const multicastEventResponseSchema = type({
	sentIds: type("string > 0").array(),
	failedIds: type("string > 0").array(),
});

export const workflowRunListCursorSchema = type({ id: "string > 0" });

const MAX_QUEUES_PER_CLAIM = 50;

export const claimReadyRequestSchema = type({
	workflows: type({
		source: workflowSourceSchema,
		name: "string > 0",
		versionId: "string > 0",
	})
		.array()
		.atLeastLength(1),
	"pools?": type("string > 0").array().or("undefined"),
	limit: "0 < number.integer <= 100",
}).narrow(({ workflows, pools }, context) => {
	// The claim query runs one read per workflow and pool.
	const queueCount = workflows.length * Math.max(pools?.length ?? 0, 1);
	return (
		queueCount <= MAX_QUEUES_PER_CLAIM ||
		context.reject({
			expected: `at most ${MAX_QUEUES_PER_CLAIM} queues, one per workflow and pool`,
			actual: `${queueCount}`,
		})
	);
});
