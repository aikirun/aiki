CREATE TYPE "public"."attribute_definition_status" AS ENUM('active', 'inactive');--> statement-breakpoint
CREATE TYPE "public"."attribute_type" AS ENUM('text', 'boolean');--> statement-breakpoint
CREATE TABLE "attribute_definition" (
	"id" text PRIMARY KEY NOT NULL,
	"namespace_id" text,
	"name" text NOT NULL,
	"type" "attribute_type" NOT NULL,
	"status" "attribute_definition_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uqidx_attribute_definition_namespace_name" ON "attribute_definition" USING btree ("namespace_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "uqidx_attribute_definition_system_name" ON "attribute_definition" USING btree ("name") WHERE "attribute_definition"."namespace_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uqidx_attribute_definition_id_type" ON "attribute_definition" USING btree ("id","type");--> statement-breakpoint
CREATE TRIGGER trg_attribute_definition_updated_at
  BEFORE UPDATE ON "attribute_definition"
  FOR EACH ROW
  EXECUTE FUNCTION server_set_updated_at_column();
