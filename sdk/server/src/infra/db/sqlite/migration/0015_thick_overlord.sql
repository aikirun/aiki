ALTER TABLE `workflow_run_or_task_state_transition` RENAME COLUMN `task_sequence` TO `sequence`;--> statement-breakpoint
ALTER TABLE `workflow_run` ADD `parent_workflow_run_sequence` integer;