ALTER TABLE "state_transition" RENAME TO "workflow_run_or_task_state_transition";--> statement-breakpoint
ALTER TABLE "workflow_run_or_task_state_transition" RENAME CONSTRAINT "fk_state_transition_workflow_run" TO "fk_workflow_run_or_task_state_transition_workflow_run";--> statement-breakpoint
ALTER TABLE "workflow_run_or_task_state_transition" RENAME CONSTRAINT "fk_state_transition_task" TO "fk_workflow_run_or_task_state_transition_task";--> statement-breakpoint
ALTER TABLE "workflow_run_or_task_state_transition" RENAME CONSTRAINT "chk_state_transition_columns_match_type" TO "chk_workflow_run_or_task_state_transition_columns_match_type";--> statement-breakpoint
ALTER TABLE "workflow_run_or_task_state_transition" RENAME CONSTRAINT "chk_state_transition_status_matches_type" TO "chk_workflow_run_or_task_state_transition_status_matches_type";--> statement-breakpoint
ALTER INDEX "idx_state_transition_workflow_run_id" RENAME TO "idx_workflow_run_or_task_state_transition_workflow_run_id";
