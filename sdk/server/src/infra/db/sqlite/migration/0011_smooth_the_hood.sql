ALTER TABLE `state_transition` RENAME TO `workflow_run_or_task_state_transition`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_workflow_run_or_task_state_transition` (
	`id` text PRIMARY KEY NOT NULL,
	`workflow_run_id` text NOT NULL,
	`type` text NOT NULL,
	`task_id` text,
	`status` text GENERATED ALWAYS AS (json_extract("state", '$.status')) STORED NOT NULL,
	`attempt` integer NOT NULL,
	`revision` integer NOT NULL,
	`task_sequence` integer,
	`state` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`workflow_run_id`) REFERENCES `workflow_run`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_workflow_run_or_task_state_transition_type" CHECK("type" IN ('workflow_run', 'task')),
	CONSTRAINT "chk_workflow_run_or_task_state_transition_columns_match_type" CHECK(("type" = 'workflow_run' AND "task_id" IS NULL AND "task_sequence" IS NULL) OR ("type" = 'task' AND "task_id" IS NOT NULL AND "task_sequence" IS NOT NULL AND "task_sequence" >= 0)),
	CONSTRAINT "chk_workflow_run_or_task_state_transition_status_matches_type" CHECK(("type" = 'workflow_run' AND "status" IN ('scheduled', 'queued', 'running', 'paused', 'sleeping', 'awaiting_event', 'awaiting_retry', 'awaiting_task_retry', 'awaiting_child_workflow', 'stalled', 'cancelled', 'completed', 'failed')) OR ("type" = 'task' AND "status" IN ('running', 'awaiting_retry', 'completed', 'failed', 'discarded')))
);
--> statement-breakpoint
INSERT INTO `__new_workflow_run_or_task_state_transition`("id", "workflow_run_id", "type", "task_id", "attempt", "revision", "task_sequence", "state", "created_at") SELECT "id", "workflow_run_id", "type", "task_id", "attempt", "revision", "task_sequence", "state", "created_at" FROM `workflow_run_or_task_state_transition`;--> statement-breakpoint
DROP TABLE `workflow_run_or_task_state_transition`;--> statement-breakpoint
ALTER TABLE `__new_workflow_run_or_task_state_transition` RENAME TO `workflow_run_or_task_state_transition`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_or_task_state_transition_workflow_run_id` ON `workflow_run_or_task_state_transition` (`workflow_run_id`,`revision`,(CASE "type" WHEN 'workflow_run' THEN 0 WHEN 'task' THEN 1 END),`task_sequence`,`id`);--> statement-breakpoint
CREATE TABLE `__new_child_workflow_run_wait` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_workflow_run_id` text NOT NULL,
	`child_workflow_run_id` text NOT NULL,
	`child_workflow_run_status` text,
	`status` text NOT NULL,
	`completed_at` integer,
	`timed_out_at` integer,
	`child_workflow_run_state_transition_id` text,
	`signal_sequence` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`parent_workflow_run_id`) REFERENCES `workflow_run`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`child_workflow_run_id`) REFERENCES `workflow_run`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`child_workflow_run_state_transition_id`) REFERENCES `workflow_run_or_task_state_transition`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_child_workflow_run_wait_status" CHECK("status" IN ('completed', 'timeout')),
	CONSTRAINT "chk_child_workflow_run_wait_child_workflow_run_status" CHECK("child_workflow_run_status" IS NULL OR "child_workflow_run_status" IN ('cancelled', 'completed', 'failed')),
	CONSTRAINT "chk_child_workflow_run_wait_completed_invariants" CHECK("status" != 'completed' OR ("completed_at" IS NOT NULL AND "child_workflow_run_state_transition_id" IS NOT NULL AND "child_workflow_run_status" IS NOT NULL AND "signal_sequence" IS NOT NULL)),
	CONSTRAINT "chk_child_workflow_run_wait_timeout_invariants" CHECK("status" != 'timeout' OR ("timed_out_at" IS NOT NULL AND "child_workflow_run_status" IS NULL AND "child_workflow_run_state_transition_id" IS NULL AND "signal_sequence" IS NULL))
);
--> statement-breakpoint
INSERT INTO `__new_child_workflow_run_wait`("id", "parent_workflow_run_id", "child_workflow_run_id", "child_workflow_run_status", "status", "completed_at", "timed_out_at", "child_workflow_run_state_transition_id", "signal_sequence", "created_at") SELECT "id", "parent_workflow_run_id", "child_workflow_run_id", "child_workflow_run_status", "status", "completed_at", "timed_out_at", "child_workflow_run_state_transition_id", "signal_sequence", "created_at" FROM `child_workflow_run_wait`;--> statement-breakpoint
DROP TABLE `child_workflow_run_wait`;--> statement-breakpoint
ALTER TABLE `__new_child_workflow_run_wait` RENAME TO `child_workflow_run_wait`;--> statement-breakpoint
CREATE INDEX `idx_child_workflow_run_wait_parent_id` ON `child_workflow_run_wait` (`parent_workflow_run_id`,`id`);
