INSERT INTO "schedule_state_transition" (id, schedule_id, revision, state, created_at)
SELECT id, schedule_id, revision, state, created_at
FROM "state_transition"
WHERE type = 'schedule'
ON CONFLICT (id) DO NOTHING;--> statement-breakpoint
DELETE FROM "state_transition" WHERE type = 'schedule';--> statement-breakpoint
CREATE TYPE "public"."workflow_run_or_task_state_transition_type" AS ENUM('workflow_run', 'task');--> statement-breakpoint
ALTER TABLE "state_transition" DROP CONSTRAINT "chk_state_transition_columns_match_type";--> statement-breakpoint
ALTER TABLE "state_transition" DROP CONSTRAINT "chk_state_transition_status_matches_type";--> statement-breakpoint
ALTER TABLE "state_transition" DROP CONSTRAINT "fk_state_transition_schedule";
--> statement-breakpoint
DROP INDEX "idx_state_transition_schedule_id";--> statement-breakpoint
DROP INDEX "idx_state_transition_workflow_run_id";--> statement-breakpoint
ALTER TABLE "state_transition" ALTER COLUMN "workflow_run_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "state_transition" ALTER COLUMN "type" SET DATA TYPE "public"."workflow_run_or_task_state_transition_type" USING "type"::text::"public"."workflow_run_or_task_state_transition_type";--> statement-breakpoint
ALTER TABLE "state_transition" ALTER COLUMN "attempt" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_state_transition_workflow_run_id" ON "state_transition" USING btree ("workflow_run_id","revision","type","task_sequence","id");--> statement-breakpoint
ALTER TABLE "state_transition" DROP COLUMN "schedule_id";--> statement-breakpoint
ALTER TABLE "state_transition" ADD CONSTRAINT "chk_state_transition_columns_match_type" CHECK (("state_transition"."type" = 'workflow_run' AND "state_transition"."task_id" IS NULL AND "state_transition"."task_sequence" IS NULL) OR ("state_transition"."type" = 'task' AND "state_transition"."task_id" IS NOT NULL AND "state_transition"."task_sequence" IS NOT NULL AND "state_transition"."task_sequence" >= 0));--> statement-breakpoint
ALTER TABLE "state_transition" ADD CONSTRAINT "chk_state_transition_status_matches_type" CHECK (("state_transition"."type" = 'workflow_run' AND "state_transition"."status" = ANY(enum_range(NULL::workflow_run_status)::text[])) OR ("state_transition"."type" = 'task' AND "state_transition"."status" = ANY(enum_range(NULL::task_status)::text[])));--> statement-breakpoint
DROP TYPE "public"."state_transition_type";
