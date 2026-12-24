CREATE TABLE `workflow_run_attribute` (
	`workflow_run_id` text NOT NULL,
	`attribute_definition_id` text NOT NULL,
	`type` text NOT NULL,
	`namespace_id` text NOT NULL,
	`text_value` text,
	`boolean_value` integer,
	PRIMARY KEY(`workflow_run_id`, `attribute_definition_id`),
	FOREIGN KEY (`workflow_run_id`) REFERENCES `workflow_run`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`attribute_definition_id`,`type`) REFERENCES `attribute_definition`(`id`,`type`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_workflow_run_attribute_type" CHECK("workflow_run_attribute"."type" IN ('text', 'boolean')),
	CONSTRAINT "chk_workflow_run_attribute_value_matches_type" CHECK(("workflow_run_attribute"."type" = 'text' AND "workflow_run_attribute"."text_value" IS NOT NULL AND "workflow_run_attribute"."boolean_value" IS NULL) OR ("workflow_run_attribute"."type" = 'boolean' AND "workflow_run_attribute"."boolean_value" IS NOT NULL AND "workflow_run_attribute"."text_value" IS NULL))
);
--> statement-breakpoint
CREATE INDEX `idx_workflow_run_attribute_search` ON `workflow_run_attribute` (`attribute_definition_id`,`namespace_id`,`text_value`,`boolean_value`,`workflow_run_id`);