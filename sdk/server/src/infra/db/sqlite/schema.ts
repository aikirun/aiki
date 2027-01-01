import type { TimestampMs } from "@aikirun/lib/timestamp";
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
	SLEEP_STATUSES,
	TERMINAL_WORKFLOW_RUN_STATUSES,
	WORKFLOW_RUN_STATUSES,
	type WorkflowRunOptions,
} from "@aikirun/types/workflow/run";
import { TASK_STATUSES, type TaskStartOptions } from "@aikirun/types/workflow/task";
import { relations, type SQL, sql } from "drizzle-orm";
import {
	check,
	foreignKey,
	index,
	integer,
	real,
	type SQLiteColumn,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";

import { timestampMs } from "./timestamp";
import { ATTRIBUTE_COLUMNS } from "../../../lib/attribute";
import { EVENT_OR_WAIT_TIMEOUT_TYPES } from "../constants/event-or-wait-timeout";
import { TERMINAL_CHILD_RUN_SIGNAL_OR_WAIT_TIMEOUT_TYPES } from "../constants/terminal-child-run-signal-or-wait-timeout";
import { WORKFLOW_RUN_OR_TASK_STATE_TRANSITION_TYPES } from "../constants/workflow-run-or-task-state-transition";
import { WORKFLOW_RUN_OUTBOX_STATUSES } from "../constants/workflow-run-outbox";

const NOW_MS = sql`(cast(unixepoch('subsec') * 1000 as integer))`;

const boolean = (name: string) => integer(name, { mode: "boolean" });

// The update statement sets updated_at: a trigger runs only after the update, too late for
// RETURNING to see it. SQLite runs in this process, so this is the clock the created_at default reads.
const updatedAtMs = () =>
	timestampMs("updated_at")
		.notNull()
		.default(NOW_MS)
		.$onUpdate(() => Date.now() as TimestampMs);

// SQLite has no enum type, so each enum column carries a CHECK of its values.
function isOneOf(column: SQLiteColumn | SQL, values: readonly string[]): SQL {
	return sql`${column} IN (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;
}

export const attributeDefinition = sqliteTable(
	"attribute_definition",
	{
		id: text("id").primaryKey(),
		namespaceId: text("namespace_id").notNull(),
		type: text("type", { enum: ATTRIBUTE_TYPES }).notNull(),
		columnNumber: integer("column_number").notNull(),
		name: text("name"),
		status: text("status", { enum: ATTRIBUTE_DEFINITION_STATUSES }),
		/** When the name was first activated, not when the row was inserted. */
		createdAt: timestampMs("created_at").notNull().default(NOW_MS),
		updatedAt: updatedAtMs(),
	},
	(table) => [
		uniqueIndex("uqidx_attribute_definition_namespace_name").on(table.namespaceId, table.name),
		uniqueIndex("uqidx_attribute_definition_namespace_column").on(table.namespaceId, table.type, table.columnNumber),
		check("chk_attribute_definition_type", isOneOf(table.type, ATTRIBUTE_TYPES)),
		check("chk_attribute_definition_status", isOneOf(table.status, ATTRIBUTE_DEFINITION_STATUSES)),
		check("chk_attribute_definition_status_with_name", sql`(${table.name} IS NULL) = (${table.status} IS NULL)`),
	]
);

export const workflow = sqliteTable(
	"workflow",
	{
		id: text("id").primaryKey(),
		namespaceId: text("namespace_id").notNull(),
		source: text("source", { enum: WORKFLOW_SOURCES }).notNull(),
		name: text("name").notNull(),
		nameLowercase: text("name_lowercase").notNull(),
		versionId: text("version_id").notNull(),
		createdAt: timestampMs("created_at").notNull().default(NOW_MS),
	},
	(table) => [
		uniqueIndex("uqidx_workflow_namespace_source_name_version").on(
			table.namespaceId,
			table.source,
			table.name,
			table.versionId
		),
		index("idx_workflow_namespace_source_name_lowercase").on(
			table.namespaceId,
			table.source,
			table.nameLowercase,
			table.name
		),
		check("chk_workflow_source", isOneOf(table.source, WORKFLOW_SOURCES)),
	]
);

export const schedule = sqliteTable(
	"schedule",
	{
		id: text("id").primaryKey(),
		namespaceId: text("namespace_id").notNull(),
		workflowId: text("workflow_id").notNull(),

		status: text("status", { enum: SCHEDULE_STATUSES }).notNull(),
		clientHasherApplied: boolean("client_hasher_applied").notNull(),
		clientCodecApplied: boolean("client_codec_applied").notNull(),
		definitionInputCodecApplied: boolean("definition_input_codec_applied").notNull(),
		revision: integer("revision").notNull().default(0),

		type: text("type", { enum: SCHEDULE_TYPES }).notNull(),
		cronExpression: text("cron_expression"),
		cronTimezone: text("cron_timezone"),
		intervalMs: integer("interval_ms"),
		overlapPolicy: text("overlap_policy", { enum: SCHEDULE_OVERLAP_POLICIES }),

		workflowRunInput: text("workflow_run_input", { mode: "json" }).$type<OpaquePayload>(),
		workflowRunInputHash: text("workflow_run_input_hash").notNull(),

		definitionHash: text("definition_hash").notNull(),

		referenceId: text("reference_id"),

		workflowRunOptions: text("workflow_run_options", { mode: "json" }).$type<WorkflowRunOptions>(),

		lastOccurrence: timestampMs("last_occurrence"),
		nextRunAt: timestampMs("next_run_at").notNull(),
		latestStateTransitionId: text("latest_state_transition_id").notNull(),

		createdAt: timestampMs("created_at").notNull().default(NOW_MS),
		updatedAt: updatedAtMs(),
	},
	(table) => [
		foreignKey({
			name: "fk_schedule_workflow_id",
			columns: [table.workflowId],
			foreignColumns: [workflow.id],
		}),
		uniqueIndex("uqidx_schedule_namespace_definition").on(table.namespaceId, table.definitionHash),
		uniqueIndex("uqidx_schedule_namespace_reference").on(table.namespaceId, table.referenceId),
		index("idx_schedule_namespace_id").on(table.namespaceId, table.id),
		index("idx_schedule_namespace_status_id").on(table.namespaceId, table.status, table.id),
		index("idx_schedule_namespace_workflow_id").on(table.namespaceId, table.workflowId, table.id),
		index("idx_schedule_due_active").on(table.nextRunAt, table.id).where(sql`${table.status} = 'active'`),
		check("chk_schedule_status", isOneOf(table.status, SCHEDULE_STATUSES)),
		check("chk_schedule_type", isOneOf(table.type, SCHEDULE_TYPES)),
		check(
			"chk_schedule_overlap_policy",
			sql`${table.overlapPolicy} IS NULL OR ${isOneOf(table.overlapPolicy, SCHEDULE_OVERLAP_POLICIES)}`
		),
		check(
			"chk_schedule_spec_matches_type",
			sql`(${table.type} = 'cron' AND ${table.cronExpression} IS NOT NULL AND ${table.intervalMs} IS NULL) OR (${table.type} = 'interval' AND ${table.intervalMs} > 0 AND ${table.cronExpression} IS NULL AND ${table.cronTimezone} IS NULL)`
		),
	]
);

export const scheduleStateTransition = sqliteTable(
	"schedule_state_transition",
	{
		id: text("id").primaryKey(),
		scheduleId: text("schedule_id").notNull(),
		status: text("status")
			.notNull()
			.generatedAlwaysAs((): SQL => sql`json_extract(${scheduleStateTransition.state}, '$.status')`, {
				mode: "stored",
			}),
		revision: integer("revision").notNull(),
		state: text("state", { mode: "json" }).$type<ScheduleState>().notNull(),
		createdAt: timestampMs("created_at").notNull().default(NOW_MS),
	},
	(table) => [
		foreignKey({
			name: "fk_schedule_state_transition_schedule",
			columns: [table.scheduleId],
			foreignColumns: [schedule.id],
		}),
		index("idx_schedule_state_transition_schedule_id").on(table.scheduleId, table.revision, table.id),
		check("chk_schedule_state_transition_status", isOneOf(table.status, SCHEDULE_STATUSES)),
	]
);

export const workflowRun = sqliteTable(
	"workflow_run",
	{
		id: text("id").primaryKey(),
		namespaceId: text("namespace_id").notNull(),
		workflowId: text("workflow_id").notNull(),

		scheduleId: text("schedule_id"),

		parentWorkflowRunId: text("parent_workflow_run_id"),
		parentWorkflowRunRevision: integer("parent_workflow_run_revision"),
		parentWorkflowRunSequence: integer("parent_workflow_run_sequence"),

		status: text("status", { enum: WORKFLOW_RUN_STATUSES }).notNull(),
		clientHasherApplied: boolean("client_hasher_applied").notNull(),
		clientCodecApplied: boolean("client_codec_applied").notNull(),
		definitionInputCodecApplied: boolean("definition_input_codec_applied").notNull(),
		revision: integer("revision").notNull().default(0),
		signalSequence: integer("signal_sequence").notNull().default(0),
		attempts: integer("attempts").notNull().default(1),

		input: text("input", { mode: "json" }).$type<OpaquePayload>(),
		inputHash: text("input_hash").notNull(),
		options: text("options", { mode: "json" }).$type<WorkflowRunOptions>(),

		referenceId: text("reference_id"),

		latestStateTransitionId: text("latest_state_transition_id").notNull(),
		scheduledAt: timestampMs("scheduled_at"),
		wakeupAt: timestampMs("wakeup_at"),
		timeoutAt: timestampMs("timeout_at"),
		nextAttemptAt: timestampMs("next_attempt_at"),

		createdAt: timestampMs("created_at").notNull().default(NOW_MS),
		updatedAt: updatedAtMs(),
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

		index("idx_workflow_run_schedule_id").on(table.scheduleId, table.id).where(sql`${table.scheduleId} IS NOT NULL`),
		index("idx_workflow_run_schedule_status_id")
			.on(table.scheduleId, table.status, table.id)
			.where(sql`${table.scheduleId} IS NOT NULL`),
		index("idx_workflow_run_parent_workflow_run_status")
			.on(table.parentWorkflowRunId, table.status)
			.where(sql`${table.parentWorkflowRunId} IS NOT NULL`),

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

		check("chk_workflow_run_status", isOneOf(table.status, WORKFLOW_RUN_STATUSES)),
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
		check(
			"chk_workflow_run_parent_requires_revision_and_sequence",
			sql`${table.parentWorkflowRunId} IS NULL OR (${table.parentWorkflowRunRevision} IS NOT NULL AND ${table.parentWorkflowRunSequence} IS NOT NULL)`
		),
	]
);

export const workflowRunAttribute = sqliteTable(
	"workflow_run_attribute",
	{
		workflowRunId: text("workflow_run_id").primaryKey(),
		namespaceId: text("namespace_id").notNull(),
		terminalWorkflowRunStatus: text("terminal_workflow_run_status", { enum: TERMINAL_WORKFLOW_RUN_STATUSES }),
		string1: text("string_1"),
		string2: text("string_2"),
		string3: text("string_3"),
		string4: text("string_4"),
		string5: text("string_5"),
		string6: text("string_6"),
		string7: text("string_7"),
		string8: text("string_8"),
		string9: text("string_9"),
		string10: text("string_10"),
		boolean1: boolean("boolean_1"),
		boolean2: boolean("boolean_2"),
		boolean3: boolean("boolean_3"),
	},
	(table) => [
		foreignKey({
			name: "fk_workflow_run_attribute_run",
			columns: [table.workflowRunId],
			foreignColumns: [workflowRun.id],
		}),
		check(
			"chk_workflow_run_attribute_terminal_workflow_run_status",
			isOneOf(table.terminalWorkflowRunStatus, TERMINAL_WORKFLOW_RUN_STATUSES)
		),
		...Object.values(ATTRIBUTE_COLUMNS)
			.flat()
			.flatMap((columnKey) => {
				const column = table[columnKey];
				return [
					index(`idx_workflow_run_attribute_${column.name}`)
						.on(table.namespaceId, column, table.workflowRunId)
						.where(sql`${column} IS NOT NULL`),
					index(`idx_workflow_run_attribute_${column.name}_terminal_status`)
						.on(table.namespaceId, column, table.terminalWorkflowRunStatus, table.workflowRunId)
						.where(sql`${column} IS NOT NULL`),
				];
			}),
	]
);

export const task = sqliteTable(
	"task",
	{
		id: text("id").primaryKey(),
		name: text("name").notNull(),
		workflowRunId: text("workflow_run_id").notNull(),

		status: text("status", { enum: TASK_STATUSES }).notNull(),
		attempts: integer("attempts").notNull(),
		callOrdinal: integer("call_ordinal"),

		input: text("input", { mode: "json" }).$type<OpaquePayload>(),
		inputHash: text("input_hash").notNull(),
		options: text("options", { mode: "json" }).$type<TaskStartOptions>(),

		latestStateTransitionId: text("latest_state_transition_id").notNull(),
		nextAttemptAt: timestampMs("next_attempt_at"),

		createdAt: timestampMs("created_at").notNull().default(NOW_MS),
		updatedAt: updatedAtMs(),
	},
	(table) => [
		foreignKey({
			name: "fk_task_workflow_run",
			columns: [table.workflowRunId],
			foreignColumns: [workflowRun.id],
		}),
		uniqueIndex("uqidx_task_workflow_run_call_ordinal")
			.on(table.workflowRunId, table.callOrdinal)
			.where(sql`${table.callOrdinal} IS NOT NULL AND ${table.status} <> 'discarded'`),
		index("idx_task_workflow_run_id").on(table.workflowRunId, table.id),
		index("idx_task_workflow_run_status").on(table.workflowRunId, table.status),
		check("chk_task_status", isOneOf(table.status, TASK_STATUSES)),
	]
);

/**
 * Sorts state transition types in declaration order. Text sorts `task` before `workflow_run`,
 * but within one revision the run's transition sorts before the task transitions stamped with
 * the revision it produced.
 */
export function workflowRunOrTaskStateTransitionTypeOrder(type: SQLiteColumn): SQL {
	return sql`(CASE ${type} ${sql.raw(WORKFLOW_RUN_OR_TASK_STATE_TRANSITION_TYPES.map((value, position) => `WHEN '${value}' THEN ${position}`).join(" "))} END)`;
}

export const workflowRunOrTaskStateTransition = sqliteTable(
	"workflow_run_or_task_state_transition",
	{
		id: text("id").primaryKey(),
		workflowRunId: text("workflow_run_id").notNull(),
		type: text("type", { enum: WORKFLOW_RUN_OR_TASK_STATE_TRANSITION_TYPES }).notNull(),
		taskId: text("task_id"),
		status: text("status")
			.notNull()
			.generatedAlwaysAs((): SQL => sql`json_extract(${workflowRunOrTaskStateTransition.state}, '$.status')`, {
				mode: "stored",
			}),
		attempt: integer("attempt").notNull(),
		revision: integer("revision").notNull(),
		sequence: integer("sequence"),
		state: text("state", { mode: "json" }).notNull(),
		createdAt: timestampMs("created_at").notNull().default(NOW_MS),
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
		index("idx_workflow_run_or_task_state_transition_workflow_run_id").on(
			table.workflowRunId,
			table.revision,
			workflowRunOrTaskStateTransitionTypeOrder(table.type),
			table.sequence,
			table.id
		),
		check(
			"chk_workflow_run_or_task_state_transition_type",
			isOneOf(table.type, WORKFLOW_RUN_OR_TASK_STATE_TRANSITION_TYPES)
		),
		check(
			"chk_workflow_run_or_task_state_transition_columns_match_type",
			sql`(${table.type} = 'workflow_run' AND ${table.taskId} IS NULL AND ${table.sequence} IS NULL) OR (${table.type} = 'task' AND ${table.taskId} IS NOT NULL AND ${table.sequence} IS NOT NULL AND ${table.sequence} >= 0)`
		),
		check(
			"chk_workflow_run_or_task_state_transition_status_matches_type",
			sql`(${table.type} = 'workflow_run' AND ${isOneOf(table.status, WORKFLOW_RUN_STATUSES)}) OR (${table.type} = 'task' AND ${isOneOf(table.status, TASK_STATUSES)})`
		),
	]
);

export const sleep = sqliteTable(
	"sleep",
	{
		id: text("id").primaryKey(),
		workflowRunId: text("workflow_run_id").notNull(),

		status: text("status", { enum: SLEEP_STATUSES }).notNull(),

		durationMs: integer("duration_ms").notNull(),
		wakeupAt: timestampMs("wakeup_at").notNull(),
		completedAt: timestampMs("completed_at"),
		cancelledAt: timestampMs("cancelled_at"),

		createdAt: timestampMs("created_at").notNull().default(NOW_MS),
	},
	(table) => [
		foreignKey({
			name: "fk_sleep_workflow_run",
			columns: [table.workflowRunId],
			foreignColumns: [workflowRun.id],
		}),
		uniqueIndex("uqidx_sleep_one_active_per_run").on(table.workflowRunId).where(sql`${table.status} = 'sleeping'`),
		index("idx_sleep_workflow_run_id").on(table.workflowRunId, table.id),
		check("chk_sleep_status", isOneOf(table.status, SLEEP_STATUSES)),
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

export const eventOrWaitTimeout = sqliteTable(
	"event_or_wait_timeout",
	{
		id: text("id").primaryKey(),
		workflowRunId: text("workflow_run_id").notNull(),

		name: text("name").notNull(),
		type: text("type", { enum: EVENT_OR_WAIT_TIMEOUT_TYPES }).notNull(),
		referenceId: text("reference_id"),

		signalSequence: integer("signal_sequence").notNull(),

		data: text("data", { mode: "json" }).$type<OpaquePayload>(),
		clientCodecApplied: boolean("client_codec_applied").notNull(),

		timedOutAt: timestampMs("timed_out_at"),

		createdAt: timestampMs("created_at").notNull().default(NOW_MS),
	},
	(table) => [
		foreignKey({
			name: "fk_event_or_wait_timeout_workflow_run",
			columns: [table.workflowRunId],
			foreignColumns: [workflowRun.id],
		}),
		uniqueIndex("uqidx_event_or_wait_timeout_workflow_run_name_reference").on(
			table.workflowRunId,
			table.name,
			table.referenceId
		),
		index("idx_event_or_wait_timeout_workflow_run_signal_sequence_id").on(
			table.workflowRunId,
			table.signalSequence,
			table.id
		),
		check("chk_event_or_wait_timeout_type", isOneOf(table.type, EVENT_OR_WAIT_TIMEOUT_TYPES)),
		check(
			"chk_event_or_wait_timeout_columns_by_type",
			sql`(${table.type} = 'event' AND ${table.timedOutAt} IS NULL) OR (${table.type} = 'timeout' AND ${table.timedOutAt} IS NOT NULL AND ${table.clientCodecApplied} = false AND ${table.data} IS NULL AND ${table.referenceId} IS NULL)`
		),
	]
);

export const terminalChildRunSignalOrWaitTimeout = sqliteTable(
	"terminal_child_run_signal_or_wait_timeout",
	{
		id: text("id").primaryKey(),
		parentWorkflowRunId: text("parent_workflow_run_id").notNull(),
		childWorkflowRunId: text("child_workflow_run_id").notNull(),

		type: text("type", { enum: TERMINAL_CHILD_RUN_SIGNAL_OR_WAIT_TIMEOUT_TYPES }).notNull(),
		timedOutAt: timestampMs("timed_out_at"),

		childWorkflowRunStateTransitionId: text("child_workflow_run_state_transition_id"),

		signalSequence: integer("signal_sequence"),

		createdAt: timestampMs("created_at").notNull().default(NOW_MS),
	},
	(table) => [
		foreignKey({
			name: "fk_terminal_child_run_signal_or_wait_timeout_parent",
			columns: [table.parentWorkflowRunId],
			foreignColumns: [workflowRun.id],
		}),
		foreignKey({
			name: "fk_terminal_child_run_signal_or_wait_timeout_child",
			columns: [table.childWorkflowRunId],
			foreignColumns: [workflowRun.id],
		}),
		foreignKey({
			name: "fk_terminal_child_run_signal_or_wait_timeout_state_transition",
			columns: [table.childWorkflowRunStateTransitionId],
			foreignColumns: [workflowRunOrTaskStateTransition.id],
		}),
		index("idx_terminal_child_run_signal_or_wait_timeout_parent_id").on(table.parentWorkflowRunId, table.id),
		check(
			"chk_terminal_child_run_signal_or_wait_timeout_type",
			isOneOf(table.type, TERMINAL_CHILD_RUN_SIGNAL_OR_WAIT_TIMEOUT_TYPES)
		),
		check(
			"chk_terminal_child_run_signal_or_wait_timeout_columns_by_type",
			sql`(${table.type} = 'terminal_child_run_signal' AND ${table.childWorkflowRunStateTransitionId} IS NOT NULL AND ${table.signalSequence} IS NOT NULL AND ${table.timedOutAt} IS NULL) OR (${table.type} = 'timeout' AND ${table.timedOutAt} IS NOT NULL AND ${table.childWorkflowRunStateTransitionId} IS NULL AND ${table.signalSequence} IS NULL)`
		),
	]
);

export const workflowRunOutbox = sqliteTable(
	"workflow_run_outbox",
	{
		id: text("id").primaryKey(),
		namespaceId: text("namespace_id").notNull(),
		workflowRunId: text("workflow_run_id").notNull(),
		workflowSource: text("workflow_source", { enum: WORKFLOW_SOURCES }).notNull(),
		workflowName: text("workflow_name").notNull(),
		workflowVersionId: text("workflow_version_id").notNull(),
		pool: text("pool"),
		rank: real("rank").notNull(),

		status: text("status", { enum: WORKFLOW_RUN_OUTBOX_STATUSES }).notNull(),

		claimedAt: timestampMs("claimed_at"),
		firstPublishedAt: timestampMs("first_published_at"),
		lastPublishedAt: timestampMs("last_published_at"),
		nextPublishAttemptRank: real("next_publish_attempt_rank").notNull(),

		dispatchAttempts: integer("dispatch_attempts").notNull().default(0),

		createdAt: timestampMs("created_at").notNull().default(NOW_MS),
		updatedAt: updatedAtMs(),
	},
	(table) => [
		uniqueIndex("uqidx_workflow_run_outbox_workflow_run_id").on(table.workflowRunId),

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

		index("idx_workflow_run_outbox_list_pending")
			.on(table.nextPublishAttemptRank, table.id)
			.where(sql`${table.status} = 'pending'`),
		index("idx_workflow_run_outbox_list_published")
			.on(table.nextPublishAttemptRank, table.id)
			.where(sql`${table.status} = 'published'`),
		index("idx_workflow_run_outbox_list_claimed").on(table.claimedAt, table.id).where(sql`${table.status} = 'claimed'`),

		index("idx_workflow_run_outbox_list_unclaimed")
			.on(table.id)
			.where(sql`${table.status} IN ('pending', 'published')`),

		check("chk_workflow_run_outbox_workflow_source", isOneOf(table.workflowSource, WORKFLOW_SOURCES)),
		check("chk_workflow_run_outbox_status", isOneOf(table.status, WORKFLOW_RUN_OUTBOX_STATUSES)),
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
