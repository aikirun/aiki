DROP INDEX `idx_workflow_run_schedule_namespace`;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_schedule_id` ON `workflow_run` (`schedule_id`,`id`) WHERE "workflow_run"."schedule_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_schedule_namespace_id` ON `schedule` (`namespace_id`,`id`);--> statement-breakpoint
CREATE INDEX `idx_schedule_namespace_status_id` ON `schedule` (`namespace_id`,`status`,`id`);