CREATE TABLE `attribute_definition` (
	`id` text PRIMARY KEY NOT NULL,
	`namespace_id` text NOT NULL,
	`type` text NOT NULL,
	`column_number` integer NOT NULL,
	`name` text,
	`status` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "chk_attribute_definition_type" CHECK("attribute_definition"."type" IN ('string', 'boolean')),
	CONSTRAINT "chk_attribute_definition_status" CHECK("attribute_definition"."status" IN ('active', 'inactive')),
	CONSTRAINT "chk_attribute_definition_status_with_name" CHECK(("attribute_definition"."name" IS NULL) = ("attribute_definition"."status" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uqidx_attribute_definition_namespace_name` ON `attribute_definition` (`namespace_id`,`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `uqidx_attribute_definition_namespace_column` ON `attribute_definition` (`namespace_id`,`type`,`column_number`);--> statement-breakpoint
CREATE TABLE `workflow_run_attribute` (
	`workflow_run_id` text PRIMARY KEY NOT NULL,
	`namespace_id` text NOT NULL,
	`string_1` text,
	`string_2` text,
	`string_3` text,
	`string_4` text,
	`string_5` text,
	`string_6` text,
	`string_7` text,
	`string_8` text,
	`string_9` text,
	`string_10` text,
	`boolean_1` integer,
	`boolean_2` integer,
	`boolean_3` integer,
	FOREIGN KEY (`workflow_run_id`) REFERENCES `workflow_run`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_1` ON `workflow_run_attribute` (`namespace_id`,`string_1`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_1" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_2` ON `workflow_run_attribute` (`namespace_id`,`string_2`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_2" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_3` ON `workflow_run_attribute` (`namespace_id`,`string_3`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_3" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_4` ON `workflow_run_attribute` (`namespace_id`,`string_4`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_4" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_5` ON `workflow_run_attribute` (`namespace_id`,`string_5`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_5" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_6` ON `workflow_run_attribute` (`namespace_id`,`string_6`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_6" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_7` ON `workflow_run_attribute` (`namespace_id`,`string_7`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_7" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_8` ON `workflow_run_attribute` (`namespace_id`,`string_8`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_8" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_9` ON `workflow_run_attribute` (`namespace_id`,`string_9`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_9" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_10` ON `workflow_run_attribute` (`namespace_id`,`string_10`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_10" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_boolean_1` ON `workflow_run_attribute` (`namespace_id`,`boolean_1`,`workflow_run_id`) WHERE "workflow_run_attribute"."boolean_1" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_boolean_2` ON `workflow_run_attribute` (`namespace_id`,`boolean_2`,`workflow_run_id`) WHERE "workflow_run_attribute"."boolean_2" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_boolean_3` ON `workflow_run_attribute` (`namespace_id`,`boolean_3`,`workflow_run_id`) WHERE "workflow_run_attribute"."boolean_3" IS NOT NULL;