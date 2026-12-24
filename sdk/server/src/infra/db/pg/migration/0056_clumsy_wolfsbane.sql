CREATE TABLE "workflow_run_attribute" (
	"workflow_run_id" text NOT NULL,
	"attribute_definition_id" text NOT NULL,
	"type" "attribute_type" NOT NULL,
	"namespace_id" text NOT NULL,
	"text_value" text,
	"boolean_value" boolean,
	CONSTRAINT "pk_workflow_run_attribute" PRIMARY KEY("workflow_run_id","attribute_definition_id"),
	CONSTRAINT "chk_workflow_run_attribute_value_matches_type" CHECK (("workflow_run_attribute"."type" = 'text' AND "workflow_run_attribute"."text_value" IS NOT NULL AND "workflow_run_attribute"."boolean_value" IS NULL) OR ("workflow_run_attribute"."type" = 'boolean' AND "workflow_run_attribute"."boolean_value" IS NOT NULL AND "workflow_run_attribute"."text_value" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "workflow_run_attribute" ADD CONSTRAINT "fk_workflow_run_attribute_run" FOREIGN KEY ("workflow_run_id") REFERENCES "public"."workflow_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_run_attribute" ADD CONSTRAINT "fk_workflow_run_attribute_definition" FOREIGN KEY ("attribute_definition_id","type") REFERENCES "public"."attribute_definition"("id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_workflow_run_attribute_search" ON "workflow_run_attribute" USING btree ("attribute_definition_id","namespace_id","text_value","boolean_value","workflow_run_id");