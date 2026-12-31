UPDATE "workflow_run_or_task_state_transition"
SET "state" = jsonb_set("state", '{reason}', '"aged_out"')
WHERE "type" = 'workflow_run'
	AND "status" = 'stalled';
