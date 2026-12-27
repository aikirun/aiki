CREATE TYPE "public"."attribute_definition_status" AS ENUM('active', 'inactive');--> statement-breakpoint
CREATE TYPE "public"."attribute_type" AS ENUM('text', 'boolean');--> statement-breakpoint
CREATE TABLE "attribute_definition" (
	"id" text PRIMARY KEY NOT NULL,
	"namespace_id" text NOT NULL,
	"type" "attribute_type" NOT NULL,
	"column_number" integer NOT NULL,
	"name" text,
	"status" "attribute_definition_status",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_attribute_definition_status_with_name" CHECK (("attribute_definition"."name" IS NULL) = ("attribute_definition"."status" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "workflow_run_attribute" (
	"workflow_run_id" text PRIMARY KEY NOT NULL,
	"namespace_id" text NOT NULL,
	"text_1" text,
	"text_2" text,
	"text_3" text,
	"text_4" text,
	"text_5" text,
	"text_6" text,
	"text_7" text,
	"text_8" text,
	"text_9" text,
	"text_10" text,
	"boolean_1" boolean,
	"boolean_2" boolean,
	"boolean_3" boolean
);
--> statement-breakpoint
ALTER TABLE "workflow_run_attribute" ADD CONSTRAINT "fk_workflow_run_attribute_run" FOREIGN KEY ("workflow_run_id") REFERENCES "public"."workflow_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uqidx_attribute_definition_namespace_name" ON "attribute_definition" USING btree ("namespace_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "uqidx_attribute_definition_namespace_column" ON "attribute_definition" USING btree ("namespace_id","type","column_number");--> statement-breakpoint
CREATE INDEX "idx_workflow_run_attribute_text_1" ON "workflow_run_attribute" USING btree ("namespace_id","text_1","workflow_run_id") WHERE "workflow_run_attribute"."text_1" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_workflow_run_attribute_text_2" ON "workflow_run_attribute" USING btree ("namespace_id","text_2","workflow_run_id") WHERE "workflow_run_attribute"."text_2" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_workflow_run_attribute_text_3" ON "workflow_run_attribute" USING btree ("namespace_id","text_3","workflow_run_id") WHERE "workflow_run_attribute"."text_3" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_workflow_run_attribute_text_4" ON "workflow_run_attribute" USING btree ("namespace_id","text_4","workflow_run_id") WHERE "workflow_run_attribute"."text_4" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_workflow_run_attribute_text_5" ON "workflow_run_attribute" USING btree ("namespace_id","text_5","workflow_run_id") WHERE "workflow_run_attribute"."text_5" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_workflow_run_attribute_text_6" ON "workflow_run_attribute" USING btree ("namespace_id","text_6","workflow_run_id") WHERE "workflow_run_attribute"."text_6" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_workflow_run_attribute_text_7" ON "workflow_run_attribute" USING btree ("namespace_id","text_7","workflow_run_id") WHERE "workflow_run_attribute"."text_7" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_workflow_run_attribute_text_8" ON "workflow_run_attribute" USING btree ("namespace_id","text_8","workflow_run_id") WHERE "workflow_run_attribute"."text_8" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_workflow_run_attribute_text_9" ON "workflow_run_attribute" USING btree ("namespace_id","text_9","workflow_run_id") WHERE "workflow_run_attribute"."text_9" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_workflow_run_attribute_text_10" ON "workflow_run_attribute" USING btree ("namespace_id","text_10","workflow_run_id") WHERE "workflow_run_attribute"."text_10" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_workflow_run_attribute_boolean_1" ON "workflow_run_attribute" USING btree ("namespace_id","boolean_1","workflow_run_id") WHERE "workflow_run_attribute"."boolean_1" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_workflow_run_attribute_boolean_2" ON "workflow_run_attribute" USING btree ("namespace_id","boolean_2","workflow_run_id") WHERE "workflow_run_attribute"."boolean_2" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_workflow_run_attribute_boolean_3" ON "workflow_run_attribute" USING btree ("namespace_id","boolean_3","workflow_run_id") WHERE "workflow_run_attribute"."boolean_3" IS NOT NULL;--> statement-breakpoint
CREATE TRIGGER trg_attribute_definition_updated_at
  BEFORE UPDATE ON "attribute_definition"
  FOR EACH ROW
  EXECUTE FUNCTION server_set_updated_at_column();
