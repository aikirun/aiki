ALTER TABLE "sleep" ALTER COLUMN "name" DROP NOT NULL;--> statement-breakpoint
UPDATE "sleep"
SET duration_ms = (
	SELECT greatest(
		1,
		(extract(epoch FROM "sleep".wakeup_at) * 1000)::bigint - (
			SELECT sum(
				(strpos('0123456789ABCDEFGHJKMNPQRSTVWXYZ', upper(substr(transition.id, digit_index, 1))) - 1)::bigint
					<< (5 * (10 - digit_index))
			)::bigint
			FROM generate_series(1, 10) AS digit_index
		)
	)
	FROM "state_transition" AS transition
	WHERE transition.workflow_run_id = "sleep".workflow_run_id
		AND transition.type = 'workflow_run'
		AND transition.status = 'sleeping'
		AND coalesce(transition.state->>'wakeupAt', transition.state->>'awakeAt')::bigint
			= (extract(epoch FROM "sleep".wakeup_at) * 1000)::bigint
	LIMIT 1
)
WHERE duration_ms IS NULL
	AND workflow_run_id IN (SELECT id FROM "workflow_run" WHERE status IN ('completed', 'failed', 'cancelled'));--> statement-breakpoint
ALTER TABLE "sleep" ALTER COLUMN "duration_ms" SET NOT NULL;
