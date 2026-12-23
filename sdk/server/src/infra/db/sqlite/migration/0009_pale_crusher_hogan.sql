CREATE TABLE `schedule_state_transition` (
	`id` text PRIMARY KEY NOT NULL,
	`schedule_id` text NOT NULL,
	`status` text GENERATED ALWAYS AS (json_extract("state", '$.status')) STORED NOT NULL,
	`revision` integer NOT NULL,
	`state` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`schedule_id`) REFERENCES `schedule`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_schedule_state_transition_status" CHECK("schedule_state_transition"."status" IN ('active', 'paused', 'inactive'))
);
--> statement-breakpoint
CREATE INDEX `idx_schedule_state_transition_schedule_id` ON `schedule_state_transition` (`schedule_id`,`revision`,`id`);--> statement-breakpoint
INSERT INTO `schedule_state_transition` (id, schedule_id, revision, state, created_at)
SELECT id, schedule_id, revision, state, created_at
FROM `state_transition`
WHERE type = 'schedule';
