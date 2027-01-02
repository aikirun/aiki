PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_workflow_run` (
	`id` text PRIMARY KEY NOT NULL,
	`namespace_id` text NOT NULL,
	`workflow_id` text NOT NULL,
	`schedule_id` text,
	`parent_workflow_run_id` text,
	`parent_workflow_run_revision` integer,
	`parent_workflow_run_sequence` integer,
	`status` text NOT NULL,
	`client_hasher_applied` integer NOT NULL,
	`client_codec_applied` integer NOT NULL,
	`definition_input_codec_applied` integer NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`signal_sequence` integer DEFAULT 0 NOT NULL,
	`attempts` integer DEFAULT 1 NOT NULL,
	`input` text,
	`input_hash` text NOT NULL,
	`options` text,
	`reference_id` text,
	`latest_state_transition_id` text NOT NULL,
	`scheduled_at` integer,
	`wakeup_at` integer,
	`timeout_at` integer,
	`next_attempt_at` integer,
	`started_awaiting_fix_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`workflow_id`) REFERENCES `workflow`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`schedule_id`) REFERENCES `schedule`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`parent_workflow_run_id`) REFERENCES `workflow_run`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_workflow_run_status" CHECK("status" IN ('scheduled', 'queued', 'running', 'paused', 'sleeping', 'awaiting_event', 'awaiting_retry', 'awaiting_task_retry', 'awaiting_child_workflow', 'awaiting_fix', 'stalled', 'cancelled', 'completed', 'failed')),
	CONSTRAINT "chk_workflow_run_sleeping_requires_wakeup_at" CHECK("status" != 'sleeping' OR "wakeup_at" IS NOT NULL),
	CONSTRAINT "chk_workflow_run_scheduled_requires_scheduled_at" CHECK("status" != 'scheduled' OR "scheduled_at" IS NOT NULL),
	CONSTRAINT "chk_workflow_run_awaiting_attempt_requires_next_attempt_at" CHECK("status" NOT IN ('awaiting_retry', 'awaiting_task_retry', 'awaiting_fix') OR "next_attempt_at" IS NOT NULL),
	CONSTRAINT "chk_workflow_run_parent_requires_revision_and_sequence" CHECK("parent_workflow_run_id" IS NULL OR ("parent_workflow_run_revision" IS NOT NULL AND "parent_workflow_run_sequence" IS NOT NULL))
);
--> statement-breakpoint
INSERT INTO `__new_workflow_run`("id", "namespace_id", "workflow_id", "schedule_id", "parent_workflow_run_id", "parent_workflow_run_revision", "parent_workflow_run_sequence", "status", "client_hasher_applied", "client_codec_applied", "definition_input_codec_applied", "revision", "signal_sequence", "attempts", "input", "input_hash", "options", "reference_id", "latest_state_transition_id", "scheduled_at", "wakeup_at", "timeout_at", "next_attempt_at", "created_at", "updated_at") SELECT "id", "namespace_id", "workflow_id", "schedule_id", "parent_workflow_run_id", "parent_workflow_run_revision", "parent_workflow_run_sequence", "status", "client_hasher_applied", "client_codec_applied", "definition_input_codec_applied", "revision", "signal_sequence", "attempts", "input", "input_hash", "options", "reference_id", "latest_state_transition_id", "scheduled_at", "wakeup_at", "timeout_at", "next_attempt_at", "created_at", "updated_at" FROM `workflow_run`;--> statement-breakpoint
DROP TABLE `workflow_run`;--> statement-breakpoint
ALTER TABLE `__new_workflow_run` RENAME TO `workflow_run`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `uqidx_workflow_run_workflow_reference` ON `workflow_run` (`workflow_id`,`reference_id`) WHERE "workflow_run"."reference_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_namespace_id` ON `workflow_run` (`namespace_id`,`id`);--> statement-breakpoint
CREATE INDEX `idx_workflow_run_namespace_status_id` ON `workflow_run` (`namespace_id`,`status`,`id`);--> statement-breakpoint
CREATE INDEX `idx_workflow_run_workflow_id` ON `workflow_run` (`workflow_id`,`id`);--> statement-breakpoint
CREATE INDEX `idx_workflow_run_workflow_status_id` ON `workflow_run` (`workflow_id`,`status`,`id`);--> statement-breakpoint
CREATE INDEX `idx_workflow_run_schedule_id` ON `workflow_run` (`schedule_id`,`id`) WHERE "workflow_run"."schedule_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_schedule_status_id` ON `workflow_run` (`schedule_id`,`status`,`id`) WHERE "workflow_run"."schedule_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_parent_workflow_run_status` ON `workflow_run` (`parent_workflow_run_id`,`status`) WHERE "workflow_run"."parent_workflow_run_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_due_scheduled` ON `workflow_run` (`scheduled_at`,`id`) WHERE "workflow_run"."status" = 'scheduled';--> statement-breakpoint
CREATE INDEX `idx_workflow_run_due_sleeping` ON `workflow_run` (`wakeup_at`,`id`) WHERE "workflow_run"."status" = 'sleeping';--> statement-breakpoint
CREATE INDEX `idx_workflow_run_due_awaiting_event` ON `workflow_run` (`timeout_at`,`id`) WHERE "workflow_run"."status" = 'awaiting_event';--> statement-breakpoint
CREATE INDEX `idx_workflow_run_due_awaiting_child_workflow` ON `workflow_run` (`timeout_at`,`id`) WHERE "workflow_run"."status" = 'awaiting_child_workflow';--> statement-breakpoint
CREATE INDEX `idx_workflow_run_due_awaiting_retry` ON `workflow_run` (`next_attempt_at`,`id`) WHERE "workflow_run"."status" = 'awaiting_retry';--> statement-breakpoint
CREATE INDEX `idx_workflow_run_due_awaiting_task_retry` ON `workflow_run` (`next_attempt_at`,`id`) WHERE "workflow_run"."status" = 'awaiting_task_retry';--> statement-breakpoint
CREATE INDEX `idx_workflow_run_due_awaiting_fix` ON `workflow_run` (`next_attempt_at`,`id`) WHERE "workflow_run"."status" = 'awaiting_fix';--> statement-breakpoint
CREATE TABLE `__new_workflow_run_or_task_state_transition` (
	`id` text PRIMARY KEY NOT NULL,
	`workflow_run_id` text NOT NULL,
	`type` text NOT NULL,
	`task_id` text,
	`status` text GENERATED ALWAYS AS (json_extract("state", '$.status')) STORED NOT NULL,
	`attempt` integer NOT NULL,
	`revision` integer NOT NULL,
	`sequence` integer,
	`state` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`workflow_run_id`) REFERENCES `workflow_run`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_workflow_run_or_task_state_transition_type" CHECK("type" IN ('workflow_run', 'task')),
	CONSTRAINT "chk_workflow_run_or_task_state_transition_columns_match_type" CHECK(("type" = 'workflow_run' AND "task_id" IS NULL AND "sequence" IS NULL) OR ("type" = 'task' AND "task_id" IS NOT NULL AND "sequence" IS NOT NULL AND "sequence" >= 0)),
	CONSTRAINT "chk_workflow_run_or_task_state_transition_status_matches_type" CHECK(("type" = 'workflow_run' AND "status" IN ('scheduled', 'queued', 'running', 'paused', 'sleeping', 'awaiting_event', 'awaiting_retry', 'awaiting_task_retry', 'awaiting_child_workflow', 'awaiting_fix', 'stalled', 'cancelled', 'completed', 'failed')) OR ("type" = 'task' AND "status" IN ('running', 'awaiting_retry', 'completed', 'failed', 'discarded')))
);
--> statement-breakpoint
INSERT INTO `__new_workflow_run_or_task_state_transition`("id", "workflow_run_id", "type", "task_id", "attempt", "revision", "sequence", "state", "created_at") SELECT "id", "workflow_run_id", "type", "task_id", "attempt", "revision", "sequence", "state", "created_at" FROM `workflow_run_or_task_state_transition`;--> statement-breakpoint
DROP TABLE `workflow_run_or_task_state_transition`;--> statement-breakpoint
ALTER TABLE `__new_workflow_run_or_task_state_transition` RENAME TO `workflow_run_or_task_state_transition`;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_or_task_state_transition_workflow_run_id` ON `workflow_run_or_task_state_transition` (`workflow_run_id`,`revision`,(CASE "type" WHEN 'workflow_run' THEN 0 WHEN 'task' THEN 1 END),`sequence`,`id`);