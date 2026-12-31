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
-- "running" transition produced. On Postgres, created_at is the time a transaction started, not the
-- time it finished. So a transition of another kind can start just before the child is created and
-- finish just after it:
--
--   10:00:00.100  a cancel of the parent starts         its transition gets created_at .100
--   10:00:00.101  the child is created at revision 2    the child gets created_at .101
--   10:00:00.102  the cancel finishes as revision 3
--
-- The latest transition of any kind at or before .101 is the cancel, revision 3, which is wrong. The
-- latest "running" one is revision 2, which is right.
--
-- One case is still not caught. A second worker can pick up the run while the first one is still
-- executing it, and move it from running to running. That transition gets the time its transaction
-- started, but the run's revision changes only later in that transaction, when the run is updated.
-- If the first worker creates a child in between, the child is accepted at the old revision but has
-- a later created_at than the new transition:
--
--   .100  worker B starts moving the run to running   its transition gets created_at .100
--   .101  worker A creates a child at revision 2      accepted: the run is still at revision 2
--   .102  worker B's update of the run goes through   the run is now at revision 3
--
-- That child gets revision 3 instead of 2. If worker B updates the run first, worker A's child is
-- refused because its revision no longer matches, so only this short window is affected. The only
-- effect is that the dashboard shows that child under worker B's execution instead of worker A's.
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
-- From here on, every child run must have both numbers.
ALTER TABLE "workflow_run" ADD CONSTRAINT "chk_workflow_run_parent_requires_revision_and_sequence" CHECK ("workflow_run"."parent_workflow_run_id" IS NULL OR ("workflow_run"."parent_workflow_run_revision" IS NOT NULL AND "workflow_run"."parent_workflow_run_sequence" IS NOT NULL));
