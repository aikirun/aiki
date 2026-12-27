CREATE TABLE `event_or_wait_timeout` (
	`id` text PRIMARY KEY NOT NULL,
	`workflow_run_id` text NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`reference_id` text,
	`signal_sequence` integer NOT NULL,
	`data` text,
	`client_codec_applied` integer NOT NULL,
	`timed_out_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`workflow_run_id`) REFERENCES `workflow_run`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_event_or_wait_timeout_type" CHECK("event_or_wait_timeout"."type" IN ('event', 'timeout')),
	CONSTRAINT "chk_event_or_wait_timeout_columns_by_type" CHECK(("event_or_wait_timeout"."type" = 'event' AND "event_or_wait_timeout"."timed_out_at" IS NULL) OR ("event_or_wait_timeout"."type" = 'timeout' AND "event_or_wait_timeout"."timed_out_at" IS NOT NULL AND "event_or_wait_timeout"."client_codec_applied" = false AND "event_or_wait_timeout"."data" IS NULL AND "event_or_wait_timeout"."reference_id" IS NULL))
);
--> statement-breakpoint
INSERT INTO `event_or_wait_timeout`("id", "workflow_run_id", "name", "type", "reference_id", "signal_sequence", "data", "client_codec_applied", "timed_out_at", "created_at") SELECT "id", "workflow_run_id", "name", CASE "status" WHEN 'received' THEN 'event' WHEN 'timeout' THEN 'timeout' END, "reference_id", "signal_sequence", "data", "client_codec_applied", "timed_out_at", "created_at" FROM `event_wait`;--> statement-breakpoint
DROP TABLE `event_wait`;--> statement-breakpoint
CREATE UNIQUE INDEX `uqidx_event_or_wait_timeout_workflow_run_name_reference` ON `event_or_wait_timeout` (`workflow_run_id`,`name`,`reference_id`);--> statement-breakpoint
CREATE INDEX `idx_event_or_wait_timeout_workflow_run_signal_sequence_id` ON `event_or_wait_timeout` (`workflow_run_id`,`signal_sequence`,`id`);--> statement-breakpoint
CREATE TABLE `terminal_child_run_signal_or_wait_timeout` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_workflow_run_id` text NOT NULL,
	`child_workflow_run_id` text NOT NULL,
	`type` text NOT NULL,
	`timed_out_at` integer,
	`child_workflow_run_state_transition_id` text,
	`signal_sequence` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`parent_workflow_run_id`) REFERENCES `workflow_run`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`child_workflow_run_id`) REFERENCES `workflow_run`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`child_workflow_run_state_transition_id`) REFERENCES `workflow_run_or_task_state_transition`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_terminal_child_run_signal_or_wait_timeout_type" CHECK("terminal_child_run_signal_or_wait_timeout"."type" IN ('terminal_child_run_signal', 'timeout')),
	CONSTRAINT "chk_terminal_child_run_signal_or_wait_timeout_columns_by_type" CHECK(("terminal_child_run_signal_or_wait_timeout"."type" = 'terminal_child_run_signal' AND "terminal_child_run_signal_or_wait_timeout"."child_workflow_run_state_transition_id" IS NOT NULL AND "terminal_child_run_signal_or_wait_timeout"."signal_sequence" IS NOT NULL AND "terminal_child_run_signal_or_wait_timeout"."timed_out_at" IS NULL) OR ("terminal_child_run_signal_or_wait_timeout"."type" = 'timeout' AND "terminal_child_run_signal_or_wait_timeout"."timed_out_at" IS NOT NULL AND "terminal_child_run_signal_or_wait_timeout"."child_workflow_run_state_transition_id" IS NULL AND "terminal_child_run_signal_or_wait_timeout"."signal_sequence" IS NULL))
);
--> statement-breakpoint
INSERT INTO `terminal_child_run_signal_or_wait_timeout`("id", "parent_workflow_run_id", "child_workflow_run_id", "type", "timed_out_at", "child_workflow_run_state_transition_id", "signal_sequence", "created_at") SELECT "id", "parent_workflow_run_id", "child_workflow_run_id", CASE "status" WHEN 'completed' THEN 'terminal_child_run_signal' WHEN 'timeout' THEN 'timeout' END, "timed_out_at", "child_workflow_run_state_transition_id", "signal_sequence", "created_at" FROM `child_workflow_run_wait`;--> statement-breakpoint
DROP TABLE `child_workflow_run_wait`;--> statement-breakpoint
CREATE INDEX `idx_terminal_child_run_signal_or_wait_timeout_parent_id` ON `terminal_child_run_signal_or_wait_timeout` (`parent_workflow_run_id`,`id`);
