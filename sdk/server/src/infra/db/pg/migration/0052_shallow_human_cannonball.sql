CREATE TABLE "schedule_state_transition" (
	"id" text PRIMARY KEY NOT NULL,
	"schedule_id" text NOT NULL,
	"status" text GENERATED ALWAYS AS ("schedule_state_transition"."state"->>'status') STORED NOT NULL,
	"revision" integer NOT NULL,
	"state" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_schedule_state_transition_status" CHECK ("schedule_state_transition"."status" = ANY(enum_range(NULL::schedule_status)::text[]))
);
--> statement-breakpoint
ALTER TABLE "schedule_state_transition" ADD CONSTRAINT "fk_schedule_state_transition_schedule" FOREIGN KEY ("schedule_id") REFERENCES "public"."schedule"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_schedule_state_transition_schedule_id" ON "schedule_state_transition" USING btree ("schedule_id","revision","id");--> statement-breakpoint
INSERT INTO "schedule_state_transition" (id, schedule_id, revision, state, created_at)
SELECT id, schedule_id, revision, state, created_at
FROM "state_transition"
WHERE type = 'schedule';
