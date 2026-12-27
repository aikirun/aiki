ALTER TYPE "public"."event_wait_status" RENAME TO "event_or_wait_timeout_type";--> statement-breakpoint
ALTER TYPE "public"."event_or_wait_timeout_type" RENAME VALUE 'received' TO 'event';--> statement-breakpoint
ALTER TYPE "public"."child_workflow_run_wait_status" RENAME TO "terminal_child_run_signal_or_wait_timeout_type";--> statement-breakpoint
ALTER TYPE "public"."terminal_child_run_signal_or_wait_timeout_type" RENAME VALUE 'completed' TO 'terminal_child_run_signal';--> statement-breakpoint
ALTER TABLE "event_wait" RENAME TO "event_or_wait_timeout";--> statement-breakpoint
ALTER TABLE "event_or_wait_timeout" RENAME COLUMN "status" TO "type";--> statement-breakpoint
ALTER TABLE "event_or_wait_timeout" RENAME CONSTRAINT "fk_event_wait_workflow_run" TO "fk_event_or_wait_timeout_workflow_run";--> statement-breakpoint
ALTER INDEX "uqidx_event_wait_workflow_run_name_reference" RENAME TO "uqidx_event_or_wait_timeout_workflow_run_name_reference";--> statement-breakpoint
ALTER INDEX "idx_event_wait_workflow_run_signal_sequence_id" RENAME TO "idx_event_or_wait_timeout_workflow_run_signal_sequence_id";--> statement-breakpoint
ALTER TABLE "event_or_wait_timeout" DROP CONSTRAINT "chk_event_wait_timeout_requires_timed_out_at";--> statement-breakpoint
ALTER TABLE "event_or_wait_timeout" DROP CONSTRAINT "chk_event_wait_timeout_not_codec_applied";--> statement-breakpoint
ALTER TABLE "event_or_wait_timeout" ADD CONSTRAINT "chk_event_or_wait_timeout_columns_by_type" CHECK (("event_or_wait_timeout"."type" = 'event' AND "event_or_wait_timeout"."timed_out_at" IS NULL) OR ("event_or_wait_timeout"."type" = 'timeout' AND "event_or_wait_timeout"."timed_out_at" IS NOT NULL AND "event_or_wait_timeout"."client_codec_applied" = false AND "event_or_wait_timeout"."data" IS NULL AND "event_or_wait_timeout"."reference_id" IS NULL));--> statement-breakpoint
ALTER TABLE "child_workflow_run_wait" RENAME TO "terminal_child_run_signal_or_wait_timeout";--> statement-breakpoint
ALTER TABLE "terminal_child_run_signal_or_wait_timeout" RENAME COLUMN "status" TO "type";--> statement-breakpoint
ALTER TABLE "terminal_child_run_signal_or_wait_timeout" RENAME CONSTRAINT "fk_child_workflow_run_wait_parent" TO "fk_terminal_child_run_signal_or_wait_timeout_parent";--> statement-breakpoint
ALTER TABLE "terminal_child_run_signal_or_wait_timeout" RENAME CONSTRAINT "fk_child_workflow_run_wait_child" TO "fk_terminal_child_run_signal_or_wait_timeout_child";--> statement-breakpoint
ALTER TABLE "terminal_child_run_signal_or_wait_timeout" RENAME CONSTRAINT "fk_child_workflow_run_wait_state_transition" TO "fk_terminal_child_run_signal_or_wait_timeout_state_transition";--> statement-breakpoint
ALTER INDEX "idx_child_workflow_run_wait_parent_id" RENAME TO "idx_terminal_child_run_signal_or_wait_timeout_parent_id";--> statement-breakpoint
ALTER TABLE "terminal_child_run_signal_or_wait_timeout" DROP CONSTRAINT "chk_child_workflow_run_wait_completed_invariants";--> statement-breakpoint
ALTER TABLE "terminal_child_run_signal_or_wait_timeout" DROP CONSTRAINT "chk_child_workflow_run_wait_timeout_invariants";--> statement-breakpoint
ALTER TABLE "terminal_child_run_signal_or_wait_timeout" DROP COLUMN "child_workflow_run_status";--> statement-breakpoint
ALTER TABLE "terminal_child_run_signal_or_wait_timeout" DROP COLUMN "completed_at";--> statement-breakpoint
ALTER TABLE "terminal_child_run_signal_or_wait_timeout" ADD CONSTRAINT "chk_terminal_child_run_signal_or_wait_timeout_columns_by_type" CHECK (("terminal_child_run_signal_or_wait_timeout"."type" = 'terminal_child_run_signal' AND "terminal_child_run_signal_or_wait_timeout"."child_workflow_run_state_transition_id" IS NOT NULL AND "terminal_child_run_signal_or_wait_timeout"."signal_sequence" IS NOT NULL AND "terminal_child_run_signal_or_wait_timeout"."timed_out_at" IS NULL) OR ("terminal_child_run_signal_or_wait_timeout"."type" = 'timeout' AND "terminal_child_run_signal_or_wait_timeout"."timed_out_at" IS NOT NULL AND "terminal_child_run_signal_or_wait_timeout"."child_workflow_run_state_transition_id" IS NULL AND "terminal_child_run_signal_or_wait_timeout"."signal_sequence" IS NULL));--> statement-breakpoint
DROP TYPE "public"."terminal_workflow_run_status";
