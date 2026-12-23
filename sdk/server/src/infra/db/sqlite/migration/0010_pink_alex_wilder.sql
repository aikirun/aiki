INSERT INTO `schedule_state_transition` (id, schedule_id, revision, state, created_at)
SELECT id, schedule_id, revision, state, created_at
FROM `state_transition`
WHERE type = 'schedule'
ON CONFLICT (id) DO NOTHING;--> statement-breakpoint
DELETE FROM `state_transition` WHERE type = 'schedule';--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_state_transition` (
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
	CONSTRAINT "chk_state_transition_type" CHECK("type" IN ('workflow_run', 'task')),
	CONSTRAINT "chk_state_transition_columns_match_type" CHECK(("type" = 'workflow_run' AND "task_id" IS NULL AND "task_sequence" IS NULL) OR ("type" = 'task' AND "task_id" IS NOT NULL AND "task_sequence" IS NOT NULL AND "task_sequence" >= 0)),
	CONSTRAINT "chk_state_transition_status_matches_type" CHECK(("type" = 'workflow_run' AND "status" IN ('scheduled', 'queued', 'running', 'paused', 'sleeping', 'awaiting_event', 'awaiting_retry', 'awaiting_task_retry', 'awaiting_child_workflow', 'stalled', 'cancelled', 'completed', 'failed')) OR ("type" = 'task' AND "status" IN ('running', 'awaiting_retry', 'completed', 'failed', 'discarded')))
);
--> statement-breakpoint
INSERT INTO `__new_state_transition`("id", "workflow_run_id", "type", "task_id", "attempt", "revision", "task_sequence", "state", "created_at") SELECT "id", "workflow_run_id", "type", "task_id", "attempt", "revision", "task_sequence", "state", "created_at" FROM `state_transition`;--> statement-breakpoint
DROP TABLE `state_transition`;--> statement-breakpoint
ALTER TABLE `__new_state_transition` RENAME TO `state_transition`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `idx_state_transition_workflow_run_id` ON `state_transition` (`workflow_run_id`,`revision`,(CASE "type" WHEN 'workflow_run' THEN 0 WHEN 'task' THEN 1 END),`task_sequence`,`id`);
