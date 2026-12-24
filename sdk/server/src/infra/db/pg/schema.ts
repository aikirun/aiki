import { ATTRIBUTE_DEFINITION_STATUSES, ATTRIBUTE_TYPES } from "@aikirun/types/attribute";
import type { OpaquePayload } from "@aikirun/types/payload";
import {
	SCHEDULE_OVERLAP_POLICIES,
	SCHEDULE_STATUSES,
	SCHEDULE_TYPES,
	type ScheduleState,
} from "@aikirun/types/schedule";
import { WORKFLOW_SOURCES } from "@aikirun/types/workflow";
import {
	EVENT_WAIT_STATUSES,
	SLEEP_STATUSES,
	TERMINAL_WORKFLOW_RUN_STATUSES,
	WORKFLOW_RUN_STATUSES,
	type WorkflowRunOptions,
} from "@aikirun/types/workflow/run";
import { TASK_STATUSES, type TaskStartOptions } from "@aikirun/types/workflow/task";
import { relations, type SQL, sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	doublePrecision,
	foreignKey,
	index,
	integer,
	jsonb,
	pgEnum,
	pgTable,
	primaryKey,
	text,
	uniqueIndex,
} from "drizzle-orm/pg-core";

import { timestampMs } from "./timestamp";
import { CHILD_WORKFLOW_RUN_WAIT_STATUSES } from "../constants/child-workflow-run-wait";
import { WORKFLOW_RUN_OR_TASK_STATE_TRANSITION_TYPES } from "../constants/workflow-run-or-task-state-transition";
import { WORKFLOW_RUN_OUTBOX_STATUSES } from "../constants/workflow-run-outbox";

export const attributeTypeEnum = pgEnum("attribute_type", ATTRIBUTE_TYPES);
export const attributeDefinitionStatusEnum = pgEnum("attribute_definition_status", ATTRIBUTE_DEFINITION_STATUSES);

export const workflowSourceEnum = pgEnum("workflow_source", WORKFLOW_SOURCES);

export const scheduleStatusEnum = pgEnum("schedule_status", SCHEDULE_STATUSES);
export const scheduleTypeEnum = pgEnum("schedule_type", SCHEDULE_TYPES);
export const scheduleOverlapPolicyEnum = pgEnum("schedule_overlap_policy", SCHEDULE_OVERLAP_POLICIES);

export const workflowRunStatusEnum = pgEnum("workflow_run_status", WORKFLOW_RUN_STATUSES);
export const terminalWorkflowRunStatusEnum = pgEnum("terminal_workflow_run_status", TERMINAL_WORKFLOW_RUN_STATUSES);

export const taskStatusEnum = pgEnum("task_status", TASK_STATUSES);

export const workflowRunOrTaskStateTransitionTypeEnum = pgEnum(
	"workflow_run_or_task_state_transition_type",
	WORKFLOW_RUN_OR_TASK_STATE_TRANSITION_TYPES
);

export const sleepStatusEnum = pgEnum("sleep_status", SLEEP_STATUSES);
export const eventWaitStatusEnum = pgEnum("event_wait_status", EVENT_WAIT_STATUSES);
export const childWorkflowRunWaitStatusEnum = pgEnum(
	"child_workflow_run_wait_status",
	CHILD_WORKFLOW_RUN_WAIT_STATUSES
);

export const workflowRunOutboxStatusEnum = pgEnum("workflow_run_outbox_status", WORKFLOW_RUN_OUTBOX_STATUSES);

export const attributeDefinition = pgTable(
	"attribute_definition",
	{
		id: text("id").primaryKey(),
		/** Null for a system attribute, which every namespace shares. */
		namespaceId: text("namespace_id"),
		name: text("name").notNull(),
		type: attributeTypeEnum("type").notNull(),
		status: attributeDefinitionStatusEnum("status").notNull(),
		createdAt: timestampMs("created_at").notNull().default(sql`now()`),
		updatedAt: timestampMs("updated_at").notNull().default(sql`now()`),
	},
	(table) => [
		uniqueIndex("uqidx_attribute_definition_namespace_name").on(table.namespaceId, table.name),
		// A system attribute has no namespace, and the index above treats two nulls as different.
		uniqueIndex("uqidx_attribute_definition_system_name").on(table.name).where(sql`${table.namespaceId} IS NULL`),
		// `id` is unique by itself. This index lets another table's foreign key point at `id` and `type`
		// together, so the database refuses a row whose type differs from its definition's.
		uniqueIndex("uqidx_attribute_definition_id_type").on(table.id, table.type),
	]
);

export const workflow = pgTable(
	"workflow",
	{
		id: text("id").primaryKey(),
		namespaceId: text("namespace_id").notNull(),
		source: workflowSourceEnum("source").notNull(),
		name: text("name").notNull(),
		nameLowercase: text("name_lowercase").notNull(),
		versionId: text("version_id").notNull(),
		createdAt: timestampMs("created_at").notNull().default(sql`now()`),
	},
	(table) => [
		uniqueIndex("uqidx_workflow_namespace_source_name_version").on(
			table.namespaceId,
			table.source,
			table.name,
			table.versionId
		),
		// The "C" collation sorts in code point order, so the names sharing a prefix are one range of the index.
		index("idx_workflow_namespace_source_name_lowercase").on(
			table.namespaceId,
			table.source,
			sql`${table.nameLowercase} COLLATE "C"`,
			table.name
		),
	]
);

export const schedule = pgTable(
	"schedule",
	{
		id: text("id").primaryKey(),
		namespaceId: text("namespace_id").notNull(),
		workflowId: text("workflow_id").notNull(),

		status: scheduleStatusEnum("status").notNull(),
		clientHasherApplied: boolean("client_hasher_applied").notNull(),
		clientCodecApplied: boolean("client_codec_applied").notNull(),
		definitionInputCodecApplied: boolean("definition_input_codec_applied").notNull(),
		revision: integer("revision").notNull().default(0),

		type: scheduleTypeEnum("type").notNull(),
		cronExpression: text("cron_expression"),
		cronTimezone: text("cron_timezone"),
		intervalMs: bigint("interval_ms", { mode: "number" }),
		overlapPolicy: scheduleOverlapPolicyEnum("overlap_policy"),

		workflowRunInput: jsonb("workflow_run_input").$type<OpaquePayload>(),
		workflowRunInputHash: text("workflow_run_input_hash").notNull(),

		definitionHash: text("definition_hash").notNull(),

		referenceId: text("reference_id"),

		workflowRunOptions: jsonb("workflow_run_options").$type<WorkflowRunOptions>(),

		lastOccurrence: timestampMs("last_occurrence"),
		nextRunAt: timestampMs("next_run_at").notNull(),
		latestStateTransitionId: text("latest_state_transition_id").notNull(),

		createdAt: timestampMs("created_at").notNull().default(sql`now()`),
		updatedAt: timestampMs("updated_at").notNull().default(sql`now()`),
	},
	(table) => [
		foreignKey({
			name: "fk_schedule_workflow_id",
			columns: [table.workflowId],
			foreignColumns: [workflow.id],
		}),
		uniqueIndex("uqidx_schedule_namespace_definition").on(table.namespaceId, table.definitionHash),
		uniqueIndex("uqidx_schedule_namespace_reference").on(table.namespaceId, table.referenceId),
		index("idx_schedule_namespace_workflow").on(table.namespaceId, table.workflowId),
		// TODO: how to prevent certain namespaces from starving others
		index("idx_schedule_due_active").on(table.nextRunAt, table.id).where(sql`${table.status} = 'active'`),
		check(
			"chk_schedule_spec_matches_type",
			sql`(${table.type} = 'cron' AND ${table.cronExpression} IS NOT NULL AND ${table.intervalMs} IS NULL) OR (${table.type} = 'interval' AND ${table.intervalMs} > 0 AND ${table.cronExpression} IS NULL AND ${table.cronTimezone} IS NULL)`
		),
	]
);

export const scheduleStateTransition = pgTable(
	"schedule_state_transition",
	{
		id: text("id").primaryKey(),
		scheduleId: text("schedule_id").notNull(),
		status: text("status")
			.notNull()
			.generatedAlwaysAs((): SQL => sql`${scheduleStateTransition.state}->>'status'`),
		revision: integer("revision").notNull(),
		state: jsonb("state").$type<ScheduleState>().notNull(),
		createdAt: timestampMs("created_at").notNull().default(sql`now()`),
	},
	(table) => [
		foreignKey({
			name: "fk_schedule_state_transition_schedule",
			columns: [table.scheduleId],
			foreignColumns: [schedule.id],
		}),
		index("idx_schedule_state_transition_schedule_id").on(table.scheduleId, table.revision, table.id),
		check(
			"chk_schedule_state_transition_status",
			sql`${table.status} = ANY(enum_range(NULL::schedule_status)::text[])`
		),
	]
);

export const workflowRun = pgTable(
	"workflow_run",
	{
		id: text("id").primaryKey(),
		namespaceId: text("namespace_id").notNull(),
		workflowId: text("workflow_id").notNull(),
		scheduleId: text("schedule_id"),
		parentWorkflowRunId: text("parent_workflow_run_id"),

		status: workflowRunStatusEnum("status").notNull(),
		clientHasherApplied: boolean("client_hasher_applied").notNull(),
		clientCodecApplied: boolean("client_codec_applied").notNull(),
		definitionInputCodecApplied: boolean("definition_input_codec_applied").notNull(),
		revision: integer("revision").notNull().default(0),
		signalSequence: integer("signal_sequence").notNull().default(0),
		attempts: integer("attempts").notNull().default(1),

		input: jsonb("input").$type<OpaquePayload>(),
		inputHash: text("input_hash").notNull(),
		options: jsonb("options").$type<WorkflowRunOptions>(),

		referenceId: text("reference_id"),

		latestStateTransitionId: text("latest_state_transition_id").notNull(),
		scheduledAt: timestampMs("scheduled_at"),
		wakeupAt: timestampMs("wakeup_at"),
		timeoutAt: timestampMs("timeout_at"),
		nextAttemptAt: timestampMs("next_attempt_at"),

		createdAt: timestampMs("created_at").notNull().default(sql`now()`),
		updatedAt: timestampMs("updated_at").notNull().default(sql`now()`),
	},
	(table) => [
		foreignKey({
			name: "fk_workflow_run_workflow_id",
			columns: [table.workflowId],
			foreignColumns: [workflow.id],
		}),
		foreignKey({
			name: "fk_workflow_run_schedule_id",
			columns: [table.scheduleId],
			foreignColumns: [schedule.id],
		}),
		// Circular FKs - defined here but deferred to avoid insert order issues
		foreignKey({
			name: "fk_workflow_run_parent_workflow_run",
			columns: [table.parentWorkflowRunId],
			foreignColumns: [table.id],
		}),
		uniqueIndex("uqidx_workflow_run_workflow_reference")
			.on(table.workflowId, table.referenceId)
			.where(sql`${table.referenceId} IS NOT NULL`),

		index("idx_workflow_run_namespace_id").on(table.namespaceId, table.id),
		index("idx_workflow_run_namespace_status_id").on(table.namespaceId, table.status, table.id),

		index("idx_workflow_run_workflow_id").on(table.workflowId, table.id),
		index("idx_workflow_run_workflow_status_id").on(table.workflowId, table.status, table.id),

		index("idx_workflow_run_schedule_namespace")
			.on(table.scheduleId, table.namespaceId)
			.where(sql`${table.scheduleId} IS NOT NULL`),
		index("idx_workflow_run_parent_workflow_run_status")
			.on(table.parentWorkflowRunId, table.status)
			.where(sql`${table.parentWorkflowRunId} IS NOT NULL`),

		// TODO: will adding an index on input hash make conflict resolution faster?

		index("idx_workflow_run_due_scheduled").on(table.scheduledAt, table.id).where(sql`${table.status} = 'scheduled'`),
		index("idx_workflow_run_due_sleeping").on(table.wakeupAt, table.id).where(sql`${table.status} = 'sleeping'`),
		index("idx_workflow_run_due_awaiting_event")
			.on(table.timeoutAt, table.id)
			.where(sql`${table.status} = 'awaiting_event'`),
		index("idx_workflow_run_due_awaiting_child_workflow")
			.on(table.timeoutAt, table.id)
			.where(sql`${table.status} = 'awaiting_child_workflow'`),
		index("idx_workflow_run_due_awaiting_retry")
			.on(table.nextAttemptAt, table.id)
			.where(sql`${table.status} = 'awaiting_retry'`),
		index("idx_workflow_run_due_awaiting_task_retry")
			.on(table.nextAttemptAt, table.id)
			.where(sql`${table.status} = 'awaiting_task_retry'`),

		check(
			"chk_workflow_run_sleeping_requires_wakeup_at",
			sql`${table.status} != 'sleeping' OR ${table.wakeupAt} IS NOT NULL`
		),
		check(
			"chk_workflow_run_scheduled_requires_scheduled_at",
			sql`${table.status} != 'scheduled' OR ${table.scheduledAt} IS NOT NULL`
		),
		check(
			"chk_workflow_run_retrying_requires_next_attempt_at",
			sql`${table.status} NOT IN ('awaiting_retry', 'awaiting_task_retry') OR ${table.nextAttemptAt} IS NOT NULL`
		),
	]
);

export const workflowRunAttribute = pgTable(
	"workflow_run_attribute",
	{
		workflowRunId: text("workflow_run_id").notNull(),
		attributeDefinitionId: text("attribute_definition_id").notNull(),
		type: attributeTypeEnum("type").notNull(),
		namespaceId: text("namespace_id").notNull(),
		textValue: text("text_value"),
		booleanValue: boolean("boolean_value"),
	},
	(table) => [
		primaryKey({
			name: "pk_workflow_run_attribute",
			columns: [table.workflowRunId, table.attributeDefinitionId],
		}),
		foreignKey({
			name: "fk_workflow_run_attribute_run",
			columns: [table.workflowRunId],
			foreignColumns: [workflowRun.id],
		}),
		foreignKey({
			name: "fk_workflow_run_attribute_definition",
			columns: [table.attributeDefinitionId, table.type],
			foreignColumns: [attributeDefinition.id, attributeDefinition.type],
		}),
		// The definition id comes before the namespace id because deleting a definition makes the
		// database check for rows that reference it, and that check does not filter by namespace.
		index("idx_workflow_run_attribute_search").on(
			table.attributeDefinitionId,
			table.namespaceId,
			table.textValue,
			table.booleanValue,
			table.workflowRunId
		),
		check(
			"chk_workflow_run_attribute_value_matches_type",
			sql`(${table.type} = 'text' AND ${table.textValue} IS NOT NULL AND ${table.booleanValue} IS NULL) OR (${table.type} = 'boolean' AND ${table.booleanValue} IS NOT NULL AND ${table.textValue} IS NULL)`
		),
	]
);

export const task = pgTable(
	"task",
	{
		id: text("id").primaryKey(),
		name: text("name").notNull(),
		workflowRunId: text("workflow_run_id").notNull(),

		status: taskStatusEnum("status").notNull(),
		attempts: integer("attempts").notNull(),

		input: jsonb("input").$type<OpaquePayload>(),
		inputHash: text("input_hash").notNull(),
		options: jsonb("options").$type<TaskStartOptions>(),

		latestStateTransitionId: text("latest_state_transition_id").notNull(),
		nextAttemptAt: timestampMs("next_attempt_at"),

		createdAt: timestampMs("created_at").notNull().default(sql`now()`),
		updatedAt: timestampMs("updated_at").notNull().default(sql`now()`),
	},
	(table) => [
		foreignKey({
			name: "fk_task_workflow_run",
			columns: [table.workflowRunId],
			foreignColumns: [workflowRun.id],
		}),
		index("idx_task_workflow_run_id").on(table.workflowRunId, table.id),
		index("idx_task_workflow_run_status").on(table.workflowRunId, table.status),
	]
);

export const workflowRunOrTaskStateTransition = pgTable(
	"workflow_run_or_task_state_transition",
	{
		id: text("id").primaryKey(),
		workflowRunId: text("workflow_run_id").notNull(),
		type: workflowRunOrTaskStateTransitionTypeEnum("type").notNull(),
		taskId: text("task_id"),
		status: text("status").notNull().generatedAlwaysAs(sql`"state"->>'status'`),
		attempt: integer("attempt").notNull(),
		revision: integer("revision").notNull(),
		taskSequence: integer("task_sequence"),
		state: jsonb("state").notNull(),
		createdAt: timestampMs("created_at").notNull().default(sql`now()`),
	},
	(table) => [
		foreignKey({
			name: "fk_workflow_run_or_task_state_transition_workflow_run",
			columns: [table.workflowRunId],
			foreignColumns: [workflowRun.id],
		}),
		foreignKey({
			name: "fk_workflow_run_or_task_state_transition_task",
			columns: [table.taskId],
			foreignColumns: [task.id],
		}),
		// The type enum declares workflow_run before task, so within one revision the run's
		// transition sorts before the task transitions stamped with the revision it produced,
		// and those sort in the order the worker executing the run numbered them.
		index("idx_workflow_run_or_task_state_transition_workflow_run_id").on(
			table.workflowRunId,
			table.revision,
			table.type,
			table.taskSequence,
			table.id
		),
		check(
			"chk_workflow_run_or_task_state_transition_columns_match_type",
			sql`(${table.type} = 'workflow_run' AND ${table.taskId} IS NULL AND ${table.taskSequence} IS NULL) OR (${table.type} = 'task' AND ${table.taskId} IS NOT NULL AND ${table.taskSequence} IS NOT NULL AND ${table.taskSequence} >= 0)`
		),
		check(
			"chk_workflow_run_or_task_state_transition_status_matches_type",
			sql`(${table.type} = 'workflow_run' AND ${table.status} = ANY(enum_range(NULL::workflow_run_status)::text[])) OR (${table.type} = 'task' AND ${table.status} = ANY(enum_range(NULL::task_status)::text[]))`
		),
	]
);

export const sleep = pgTable(
	"sleep",
	{
		id: text("id").primaryKey(),
		workflowRunId: text("workflow_run_id").notNull(),

		status: sleepStatusEnum("status").notNull(),

		durationMs: bigint("duration_ms", { mode: "number" }).notNull(),
		wakeupAt: timestampMs("wakeup_at").notNull(),
		completedAt: timestampMs("completed_at"),
		cancelledAt: timestampMs("cancelled_at"),

		createdAt: timestampMs("created_at").notNull().default(sql`now()`),
	},
	(table) => [
		foreignKey({
			name: "fk_sleep_workflow_run",
			columns: [table.workflowRunId],
			foreignColumns: [workflowRun.id],
		}),
		uniqueIndex("uqidx_sleep_one_active_per_run").on(table.workflowRunId).where(sql`${table.status} = 'sleeping'`),
		index("idx_sleep_workflow_run_id").on(table.workflowRunId, table.id),
		check(
			"chk_sleep_completed_requires_completed_at",
			sql`${table.status} != 'completed' OR ${table.completedAt} IS NOT NULL`
		),
		check(
			"chk_sleep_cancelled_requires_cancelled_at",
			sql`${table.status} != 'cancelled' OR ${table.cancelledAt} IS NOT NULL`
		),
	]
);

export const eventWait = pgTable(
	"event_wait",
	{
		id: text("id").primaryKey(),
		workflowRunId: text("workflow_run_id").notNull(),

		name: text("name").notNull(),
		status: eventWaitStatusEnum("status").notNull(),
		referenceId: text("reference_id"),

		// The run's signal_sequence at the moment this row was written. Rows are handed to
		// the workflow's waits in this order: the value is assigned under the run's row
		// lock, so it is exactly the order the server accepted the sends — ids order only
		// down to the millisecond and can invert two sends that land close together on
		// different server replicas. Timeout rows sit in the same ordered queue as received
		// rows, so they carry it too. It also lets a worker fetch just the rows written
		// after the copy it loaded, the same catch-up the child wait column below serves.
		signalSequence: integer("signal_sequence").notNull(),

		data: jsonb("data").$type<OpaquePayload>(),
		clientCodecApplied: boolean("client_codec_applied").notNull(),

		timedOutAt: timestampMs("timed_out_at"),

		createdAt: timestampMs("created_at").notNull().default(sql`now()`),
	},
	(table) => [
		foreignKey({
			name: "fk_event_wait_workflow_run",
			columns: [table.workflowRunId],
			foreignColumns: [workflowRun.id],
		}),
		uniqueIndex("uqidx_event_wait_workflow_run_name_reference").on(table.workflowRunId, table.name, table.referenceId),
		index("idx_event_wait_workflow_run_signal_sequence_id").on(table.workflowRunId, table.signalSequence, table.id),
		check(
			"chk_event_wait_timeout_requires_timed_out_at",
			sql`${table.status} != 'timeout' OR ${table.timedOutAt} IS NOT NULL`
		),
		check(
			"chk_event_wait_timeout_not_codec_applied",
			sql`${table.status} != 'timeout' OR ${table.clientCodecApplied} = false`
		),
	]
);

export const childWorkflowRunWait = pgTable(
	"child_workflow_run_wait",
	{
		id: text("id").primaryKey(),
		parentWorkflowRunId: text("parent_workflow_run_id").notNull(),
		childWorkflowRunId: text("child_workflow_run_id").notNull(),
		childWorkflowRunStatus: terminalWorkflowRunStatusEnum("child_workflow_run_status"),

		status: childWorkflowRunWaitStatusEnum("status").notNull(),
		completedAt: timestampMs("completed_at"),
		timedOutAt: timestampMs("timed_out_at"),

		childWorkflowRunStateTransitionId: text("child_workflow_run_state_transition_id"),

		// The parent run's signal_sequence at the moment this row was written. A child can
		// finish while its parent is executing, so a row can land that the parent's loaded
		// copy of this table lacks; the value lets the parent fetch just the rows written
		// after its copy, instead of re-reading everything. A timeout row cannot land that
		// way — it is written only while the parent is suspended, and the parent re-reads
		// everything when it wakes — so there is nothing to catch up on, and it stays null.
		signalSequence: integer("signal_sequence"),

		createdAt: timestampMs("created_at").notNull().default(sql`now()`),
	},
	(table) => [
		foreignKey({
			name: "fk_child_workflow_run_wait_parent",
			columns: [table.parentWorkflowRunId],
			foreignColumns: [workflowRun.id],
		}),
		foreignKey({
			name: "fk_child_workflow_run_wait_child",
			columns: [table.childWorkflowRunId],
			foreignColumns: [workflowRun.id],
		}),
		foreignKey({
			name: "fk_child_workflow_run_wait_state_transition",
			columns: [table.childWorkflowRunStateTransitionId],
			foreignColumns: [workflowRunOrTaskStateTransition.id],
		}),
		index("idx_child_workflow_run_wait_parent_id").on(table.parentWorkflowRunId, table.id),
		check(
			"chk_child_workflow_run_wait_completed_invariants",
			sql`${table.status} != 'completed' OR (${table.completedAt} IS NOT NULL AND ${table.childWorkflowRunStateTransitionId} IS NOT NULL AND ${table.childWorkflowRunStatus} IS NOT NULL AND ${table.signalSequence} IS NOT NULL)`
		),
		check(
			"chk_child_workflow_run_wait_timeout_invariants",
			sql`${table.status} != 'timeout' OR (${table.timedOutAt} IS NOT NULL AND ${table.childWorkflowRunStatus} IS NULL AND ${table.childWorkflowRunStateTransitionId} IS NULL AND ${table.signalSequence} IS NULL)`
		),
	]
);

export const workflowRunOutbox = pgTable(
	"workflow_run_outbox",
	{
		id: text("id").primaryKey(),
		namespaceId: text("namespace_id").notNull(),
		workflowRunId: text("workflow_run_id").notNull(),
		workflowSource: workflowSourceEnum("workflow_source").notNull(),
		workflowName: text("workflow_name").notNull(),
		workflowVersionId: text("workflow_version_id").notNull(),
		pool: text("pool"),
		rank: doublePrecision("rank").notNull(),

		status: workflowRunOutboxStatusEnum("status").notNull(),

		claimedAt: timestampMs("claimed_at"),
		firstPublishedAt: timestampMs("first_published_at"),
		lastPublishedAt: timestampMs("last_published_at"),
		nextPublishAttemptRank: doublePrecision("next_publish_attempt_rank").notNull(),

		dispatchAttempts: integer("dispatch_attempts").notNull().default(0),

		createdAt: timestampMs("created_at").notNull().default(sql`now()`),
		updatedAt: timestampMs("updated_at").notNull().default(sql`now()`),
	},
	(table) => [
		uniqueIndex("uqidx_workflow_run_outbox_workflow_run_id").on(table.workflowRunId),

		// Claim path: worker claims rank ordered pending rows by workflow identity and pool.
		index("idx_workflow_run_outbox_claim_pending")
			.on(
				table.namespaceId,
				table.workflowSource,
				table.workflowName,
				table.workflowVersionId,
				table.pool,
				table.rank,
				table.id
			)
			.where(sql`${table.status} = 'pending'`),

		// Daemon list paths: broad scans over one status to feed broker.
		index("idx_workflow_run_outbox_list_pending")
			.on(table.nextPublishAttemptRank, table.id)
			.where(sql`${table.status} = 'pending'`),
		index("idx_workflow_run_outbox_list_published")
			.on(table.nextPublishAttemptRank, table.id)
			.where(sql`${table.status} = 'published'`),
		index("idx_workflow_run_outbox_list_claimed").on(table.claimedAt, table.id).where(sql`${table.status} = 'claimed'`),

		// Stall path: id-range scan over pending and published rows to stall those past maxAgeMs.
		// claimed rows are exempt — they are executing, not waiting for delivery.
		index("idx_workflow_run_outbox_stall_undeliverable")
			.on(table.id)
			.where(sql`${table.status} IN ('pending', 'published')`),

		check(
			"chk_workflow_run_outbox_published_requires_first_published_at",
			sql`${table.status} != 'published' OR ${table.firstPublishedAt} IS NOT NULL`
		),
		check(
			"chk_workflow_run_outbox_claimed_requires_claimed_at",
			sql`${table.status} != 'claimed' OR ${table.claimedAt} IS NOT NULL`
		),
	]
);

// Relations for circular FK references due to TypeScript inference

export const workflowRunRelations = relations(workflowRun, ({ one }) => ({
	parentWorkflowRun: one(workflowRun, {
		fields: [workflowRun.parentWorkflowRunId],
		references: [workflowRun.id],
	}),
	latestStateTransition: one(workflowRunOrTaskStateTransition, {
		fields: [workflowRun.latestStateTransitionId],
		references: [workflowRunOrTaskStateTransition.id],
	}),
}));

export const taskRelations = relations(task, ({ one }) => ({
	latestStateTransition: one(workflowRunOrTaskStateTransition, {
		fields: [task.latestStateTransitionId],
		references: [workflowRunOrTaskStateTransition.id],
	}),
}));
