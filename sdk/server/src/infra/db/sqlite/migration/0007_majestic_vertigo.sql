UPDATE `sleep`
SET duration_ms = (
	SELECT max(
		1,
		`sleep`.wakeup_at - (
			((instr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', upper(substr(transition.id, 1, 1))) - 1) << 45) +
			((instr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', upper(substr(transition.id, 2, 1))) - 1) << 40) +
			((instr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', upper(substr(transition.id, 3, 1))) - 1) << 35) +
			((instr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', upper(substr(transition.id, 4, 1))) - 1) << 30) +
			((instr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', upper(substr(transition.id, 5, 1))) - 1) << 25) +
			((instr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', upper(substr(transition.id, 6, 1))) - 1) << 20) +
			((instr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', upper(substr(transition.id, 7, 1))) - 1) << 15) +
			((instr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', upper(substr(transition.id, 8, 1))) - 1) << 10) +
			((instr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', upper(substr(transition.id, 9, 1))) - 1) << 5) +
			(instr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', upper(substr(transition.id, 10, 1))) - 1)
		)
	)
	FROM `state_transition` AS transition
	WHERE transition.workflow_run_id = `sleep`.workflow_run_id
		AND transition.type = 'workflow_run'
		AND transition.status = 'sleeping'
		AND coalesce(json_extract(transition.state, '$.wakeupAt'), json_extract(transition.state, '$.awakeAt')) = `sleep`.wakeup_at
	LIMIT 1
)
WHERE duration_ms IS NULL
	AND workflow_run_id IN (SELECT id FROM `workflow_run` WHERE status IN ('completed', 'failed', 'cancelled'));--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_sleep` (
	`id` text PRIMARY KEY NOT NULL,
	`workflow_run_id` text NOT NULL,
	`name` text,
	`status` text NOT NULL,
	`duration_ms` integer NOT NULL,
	`wakeup_at` integer NOT NULL,
	`completed_at` integer,
	`cancelled_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`workflow_run_id`) REFERENCES `workflow_run`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_sleep_status" CHECK("status" IN ('sleeping', 'completed', 'cancelled')),
	CONSTRAINT "chk_sleep_completed_requires_completed_at" CHECK("status" != 'completed' OR "completed_at" IS NOT NULL),
	CONSTRAINT "chk_sleep_cancelled_requires_cancelled_at" CHECK("status" != 'cancelled' OR "cancelled_at" IS NOT NULL)
);
--> statement-breakpoint
INSERT INTO `__new_sleep`("id", "workflow_run_id", "name", "status", "duration_ms", "wakeup_at", "completed_at", "cancelled_at", "created_at") SELECT "id", "workflow_run_id", "name", "status", "duration_ms", "wakeup_at", "completed_at", "cancelled_at", "created_at" FROM `sleep`;--> statement-breakpoint
DROP TABLE `sleep`;--> statement-breakpoint
ALTER TABLE `__new_sleep` RENAME TO `sleep`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `uqidx_sleep_one_active_per_run` ON `sleep` (`workflow_run_id`) WHERE "sleep"."status" = 'sleeping';--> statement-breakpoint
CREATE INDEX `idx_sleep_workflow_run_id` ON `sleep` (`workflow_run_id`,`id`);