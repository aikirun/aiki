CREATE TABLE `attribute_definition` (
	`id` text PRIMARY KEY NOT NULL,
	`namespace_id` text,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "chk_attribute_definition_type" CHECK("attribute_definition"."type" IN ('text', 'boolean')),
	CONSTRAINT "chk_attribute_definition_status" CHECK("attribute_definition"."status" IN ('active', 'inactive'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uqidx_attribute_definition_namespace_name` ON `attribute_definition` (`namespace_id`,`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `uqidx_attribute_definition_system_name` ON `attribute_definition` (`name`) WHERE "attribute_definition"."namespace_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `uqidx_attribute_definition_id_type` ON `attribute_definition` (`id`,`type`);