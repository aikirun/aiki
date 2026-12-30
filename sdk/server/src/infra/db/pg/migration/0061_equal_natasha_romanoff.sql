DROP INDEX "idx_schedule_namespace_workflow";--> statement-breakpoint
CREATE INDEX "idx_schedule_namespace_workflow_id" ON "schedule" USING btree ("namespace_id","workflow_id","id");