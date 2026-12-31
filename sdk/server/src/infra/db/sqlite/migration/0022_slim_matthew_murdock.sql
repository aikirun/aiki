PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_workflow_run_attribute` (
	`workflow_run_id` text PRIMARY KEY NOT NULL,
	`namespace_id` text NOT NULL,
	`terminal_workflow_run_status` text,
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
	FOREIGN KEY (`workflow_run_id`) REFERENCES `workflow_run`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_workflow_run_attribute_terminal_workflow_run_status" CHECK("terminal_workflow_run_status" IN ('cancelled', 'completed', 'failed'))
);
--> statement-breakpoint
INSERT INTO `__new_workflow_run_attribute`("workflow_run_id", "namespace_id", "terminal_workflow_run_status", "string_1", "string_2", "string_3", "string_4", "string_5", "string_6", "string_7", "string_8", "string_9", "string_10", "boolean_1", "boolean_2", "boolean_3") SELECT "attribute"."workflow_run_id", "attribute"."namespace_id", "run"."status", "attribute"."string_1", "attribute"."string_2", "attribute"."string_3", "attribute"."string_4", "attribute"."string_5", "attribute"."string_6", "attribute"."string_7", "attribute"."string_8", "attribute"."string_9", "attribute"."string_10", "attribute"."boolean_1", "attribute"."boolean_2", "attribute"."boolean_3"
FROM `workflow_run_attribute` AS "attribute"
LEFT JOIN `workflow_run` AS "run" ON "run"."id" = "attribute"."workflow_run_id" AND "run"."status" IN ('cancelled', 'completed', 'failed');--> statement-breakpoint
DROP TABLE `workflow_run_attribute`;--> statement-breakpoint
ALTER TABLE `__new_workflow_run_attribute` RENAME TO `workflow_run_attribute`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_1` ON `workflow_run_attribute` (`namespace_id`,`string_1`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_1" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_1_terminal_status` ON `workflow_run_attribute` (`namespace_id`,`string_1`,`terminal_workflow_run_status`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_1" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_2` ON `workflow_run_attribute` (`namespace_id`,`string_2`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_2" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_2_terminal_status` ON `workflow_run_attribute` (`namespace_id`,`string_2`,`terminal_workflow_run_status`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_2" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_3` ON `workflow_run_attribute` (`namespace_id`,`string_3`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_3" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_3_terminal_status` ON `workflow_run_attribute` (`namespace_id`,`string_3`,`terminal_workflow_run_status`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_3" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_4` ON `workflow_run_attribute` (`namespace_id`,`string_4`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_4" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_4_terminal_status` ON `workflow_run_attribute` (`namespace_id`,`string_4`,`terminal_workflow_run_status`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_4" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_5` ON `workflow_run_attribute` (`namespace_id`,`string_5`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_5" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_5_terminal_status` ON `workflow_run_attribute` (`namespace_id`,`string_5`,`terminal_workflow_run_status`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_5" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_6` ON `workflow_run_attribute` (`namespace_id`,`string_6`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_6" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_6_terminal_status` ON `workflow_run_attribute` (`namespace_id`,`string_6`,`terminal_workflow_run_status`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_6" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_7` ON `workflow_run_attribute` (`namespace_id`,`string_7`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_7" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_7_terminal_status` ON `workflow_run_attribute` (`namespace_id`,`string_7`,`terminal_workflow_run_status`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_7" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_8` ON `workflow_run_attribute` (`namespace_id`,`string_8`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_8" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_8_terminal_status` ON `workflow_run_attribute` (`namespace_id`,`string_8`,`terminal_workflow_run_status`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_8" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_9` ON `workflow_run_attribute` (`namespace_id`,`string_9`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_9" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_9_terminal_status` ON `workflow_run_attribute` (`namespace_id`,`string_9`,`terminal_workflow_run_status`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_9" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_10` ON `workflow_run_attribute` (`namespace_id`,`string_10`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_10" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_string_10_terminal_status` ON `workflow_run_attribute` (`namespace_id`,`string_10`,`terminal_workflow_run_status`,`workflow_run_id`) WHERE "workflow_run_attribute"."string_10" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_boolean_1` ON `workflow_run_attribute` (`namespace_id`,`boolean_1`,`workflow_run_id`) WHERE "workflow_run_attribute"."boolean_1" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_boolean_1_terminal_status` ON `workflow_run_attribute` (`namespace_id`,`boolean_1`,`terminal_workflow_run_status`,`workflow_run_id`) WHERE "workflow_run_attribute"."boolean_1" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_boolean_2` ON `workflow_run_attribute` (`namespace_id`,`boolean_2`,`workflow_run_id`) WHERE "workflow_run_attribute"."boolean_2" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_boolean_2_terminal_status` ON `workflow_run_attribute` (`namespace_id`,`boolean_2`,`terminal_workflow_run_status`,`workflow_run_id`) WHERE "workflow_run_attribute"."boolean_2" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_boolean_3` ON `workflow_run_attribute` (`namespace_id`,`boolean_3`,`workflow_run_id`) WHERE "workflow_run_attribute"."boolean_3" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_boolean_3_terminal_status` ON `workflow_run_attribute` (`namespace_id`,`boolean_3`,`terminal_workflow_run_status`,`workflow_run_id`) WHERE "workflow_run_attribute"."boolean_3" IS NOT NULL;