-- Each child run records where in its parent it was started:
--
--   parent_workflow_run_revision  the parent's revision at that moment. It says which execution of
--                                 the parent started the child.
--   parent_workflow_run_sequence  the child's place among that execution's writes. The worker
--                                 numbers task writes and child starts with one counter: 1, 2, 3, ...
--
-- Children started before these columns existed have neither number. The two updates below work them
-- out from the parent's history, and the check at the end makes both numbers required for every child.
--
-- Revision
-- --------
-- The child gets the revision of the parent's latest "running" transition whose created_at is at or
-- before the child's created_at.
--
-- Why only "running" transitions: a parent starts children only while it runs, at the revision its
-- "running" transition produced. On SQLite, transactions run one at a time and created_at is the time
-- of the insert, so created_at follows the order things happened in. The one blur is two rows written
-- in the same millisecond: a cancel written right after the child, in the same millisecond, would have
-- the same created_at. Looking only at "running" transitions skips it. (On Postgres the same rule also
-- skips transitions that started before the child and finished after it; see its copy of this
-- migration.)
--
-- A child created through the API while its parent was not running finds no "running" transition. It
-- gets the revision of the parent's latest transition of any kind instead.
UPDATE "workflow_run" AS "child"
SET "parent_workflow_run_revision" = COALESCE(
	(
		SELECT "transition"."revision"
		FROM "workflow_run_or_task_state_transition" AS "transition"
		WHERE "transition"."workflow_run_id" = "child"."parent_workflow_run_id"
			AND "transition"."type" = 'workflow_run'
			AND "transition"."status" = 'running'
			AND "transition"."created_at" <= "child"."created_at"
		ORDER BY "transition"."created_at" DESC, "transition"."revision" DESC
		LIMIT 1
	),
	(
		SELECT "transition"."revision"
		FROM "workflow_run_or_task_state_transition" AS "transition"
		WHERE "transition"."workflow_run_id" = "child"."parent_workflow_run_id"
			AND "transition"."type" = 'workflow_run'
			AND "transition"."created_at" <= "child"."created_at"
		ORDER BY "transition"."created_at" DESC, "transition"."revision" DESC
		LIMIT 1
	)
)
WHERE "child"."parent_workflow_run_id" IS NOT NULL AND "child"."parent_workflow_run_revision" IS NULL;--> statement-breakpoint
-- Sequence
-- --------
-- The child gets the highest number among the parent's task writes at the child's revision whose
-- created_at is at or before the child's, or 0 when there are none.
--
-- The old task writes are already numbered 1, 2, 3, ... with no gaps, so an old child cannot get a
-- number of its own. It shares the number of the task write just before it, and is read as coming
-- right after that write:
--
--   task write 1, task write 2, child, task write 3   the child gets 2
--   child, task write 1                               the child gets 0
--
-- If the worker sent a task write and the child start at the same time, neither came first, so either
-- order is fine.
UPDATE "workflow_run" AS "child"
SET "parent_workflow_run_sequence" = COALESCE(
	(
		SELECT max("transition"."sequence")
		FROM "workflow_run_or_task_state_transition" AS "transition"
		WHERE "transition"."workflow_run_id" = "child"."parent_workflow_run_id"
			AND "transition"."type" = 'task'
			AND "transition"."revision" = "child"."parent_workflow_run_revision"
			AND "transition"."created_at" <= "child"."created_at"
	),
	0
)
WHERE "child"."parent_workflow_run_id" IS NOT NULL AND "child"."parent_workflow_run_sequence" IS NULL;--> statement-breakpoint
-- From here on, every child run must have both numbers. SQLite cannot add a check to an existing
-- table, so the statements below rebuild workflow_run with it: create a copy that has the check, move
-- the rows into it, drop the original, rename the copy, and recreate the indexes.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_workflow_run` (
	`id` text PRIMARY KEY NOT NULL,
	`namespace_id` text NOT NULL,
	`workflow_id` text NOT NULL,
	`schedule_id` text,
	`parent_workflow_run_id` text,
	`parent_workflow_run_revision` integer,
	`parent_workflow_run_sequence` integer,
	`status` text NOT NULL,
	`client_hasher_applied` integer NOT NULL,
	`client_codec_applied` integer NOT NULL,
	`definition_input_codec_applied` integer NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`signal_sequence` integer DEFAULT 0 NOT NULL,
	`attempts` integer DEFAULT 1 NOT NULL,
	`input` text,
	`input_hash` text NOT NULL,
	`options` text,
	`reference_id` text,
	`latest_state_transition_id` text NOT NULL,
	`scheduled_at` integer,
	`wakeup_at` integer,
	`timeout_at` integer,
	`next_attempt_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`workflow_id`) REFERENCES `workflow`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`schedule_id`) REFERENCES `schedule`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`parent_workflow_run_id`) REFERENCES `workflow_run`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_workflow_run_status" CHECK("status" IN ('scheduled', 'queued', 'running', 'paused', 'sleeping', 'awaiting_event', 'awaiting_retry', 'awaiting_task_retry', 'awaiting_child_workflow', 'stalled', 'cancelled', 'completed', 'failed')),
	CONSTRAINT "chk_workflow_run_sleeping_requires_wakeup_at" CHECK("status" != 'sleeping' OR "wakeup_at" IS NOT NULL),
	CONSTRAINT "chk_workflow_run_scheduled_requires_scheduled_at" CHECK("status" != 'scheduled' OR "scheduled_at" IS NOT NULL),
	CONSTRAINT "chk_workflow_run_retrying_requires_next_attempt_at" CHECK("status" NOT IN ('awaiting_retry', 'awaiting_task_retry') OR "next_attempt_at" IS NOT NULL),
	CONSTRAINT "chk_workflow_run_parent_requires_revision_and_sequence" CHECK("parent_workflow_run_id" IS NULL OR ("parent_workflow_run_revision" IS NOT NULL AND "parent_workflow_run_sequence" IS NOT NULL))
);--> statement-breakpoint
INSERT INTO `__new_workflow_run`("id", "namespace_id", "workflow_id", "schedule_id", "parent_workflow_run_id", "parent_workflow_run_revision", "parent_workflow_run_sequence", "status", "client_hasher_applied", "client_codec_applied", "definition_input_codec_applied", "revision", "signal_sequence", "attempts", "input", "input_hash", "options", "reference_id", "latest_state_transition_id", "scheduled_at", "wakeup_at", "timeout_at", "next_attempt_at", "created_at", "updated_at") SELECT "id", "namespace_id", "workflow_id", "schedule_id", "parent_workflow_run_id", "parent_workflow_run_revision", "parent_workflow_run_sequence", "status", "client_hasher_applied", "client_codec_applied", "definition_input_codec_applied", "revision", "signal_sequence", "attempts", "input", "input_hash", "options", "reference_id", "latest_state_transition_id", "scheduled_at", "wakeup_at", "timeout_at", "next_attempt_at", "created_at", "updated_at" FROM `workflow_run`;--> statement-breakpoint
DROP TABLE `workflow_run`;--> statement-breakpoint
ALTER TABLE `__new_workflow_run` RENAME TO `workflow_run`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `uqidx_workflow_run_workflow_reference` ON `workflow_run` (`workflow_id`,`reference_id`) WHERE "workflow_run"."reference_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_namespace_id` ON `workflow_run` (`namespace_id`,`id`);--> statement-breakpoint
CREATE INDEX `idx_workflow_run_namespace_status_id` ON `workflow_run` (`namespace_id`,`status`,`id`);--> statement-breakpoint
CREATE INDEX `idx_workflow_run_workflow_id` ON `workflow_run` (`workflow_id`,`id`);--> statement-breakpoint
CREATE INDEX `idx_workflow_run_workflow_status_id` ON `workflow_run` (`workflow_id`,`status`,`id`);--> statement-breakpoint
CREATE INDEX `idx_workflow_run_schedule_namespace` ON `workflow_run` (`schedule_id`,`namespace_id`) WHERE "workflow_run"."schedule_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_parent_workflow_run_status` ON `workflow_run` (`parent_workflow_run_id`,`status`) WHERE "workflow_run"."parent_workflow_run_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_workflow_run_due_scheduled` ON `workflow_run` (`scheduled_at`,`id`) WHERE "workflow_run"."status" = 'scheduled';--> statement-breakpoint
CREATE INDEX `idx_workflow_run_due_sleeping` ON `workflow_run` (`wakeup_at`,`id`) WHERE "workflow_run"."status" = 'sleeping';--> statement-breakpoint
CREATE INDEX `idx_workflow_run_due_awaiting_event` ON `workflow_run` (`timeout_at`,`id`) WHERE "workflow_run"."status" = 'awaiting_event';--> statement-breakpoint
CREATE INDEX `idx_workflow_run_due_awaiting_child_workflow` ON `workflow_run` (`timeout_at`,`id`) WHERE "workflow_run"."status" = 'awaiting_child_workflow';--> statement-breakpoint
CREATE INDEX `idx_workflow_run_due_awaiting_retry` ON `workflow_run` (`next_attempt_at`,`id`) WHERE "workflow_run"."status" = 'awaiting_retry';--> statement-breakpoint
CREATE INDEX `idx_workflow_run_due_awaiting_task_retry` ON `workflow_run` (`next_attempt_at`,`id`) WHERE "workflow_run"."status" = 'awaiting_task_retry';
