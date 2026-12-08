import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "migration");

function openMigratedDatabase(): DatabaseSync {
	const database = new DatabaseSync(":memory:");
	const migrationFiles = fs
		.readdirSync(migrationsDir)
		.filter((fileName) => fileName.endsWith(".sql"))
		.sort();
	for (const fileName of migrationFiles) {
		const statements = fs.readFileSync(path.join(migrationsDir, fileName), "utf8").split("--> statement-breakpoint");
		for (const statement of statements) {
			database.exec(statement);
		}
	}
	// The migrations turn foreign keys back on; this test seeds no parent workflow, and only the CHECK constraints matter here.
	database.exec("PRAGMA foreign_keys = OFF");
	return database;
}

function insertWorkflowRun(
	database: DatabaseSync,
	id: string,
	status: string,
	scheduledAt: number | null,
	nextAttemptAt: number | null
) {
	database
		.prepare(
			`INSERT INTO workflow_run (id, namespace_id, workflow_id, status, client_hasher_applied, client_codec_applied, definition_input_codec_applied, input_hash, latest_state_transition_id, scheduled_at, next_attempt_at)
			 VALUES (?, 'namespace', 'workflow', ?, 0, 0, 0, 'hash', 'transition', ?, ?)`
		)
		.run(id, status, scheduledAt, nextAttemptAt);
}

test("a scheduled run needs a scheduled_at and a retrying run needs a next_attempt_at", () => {
	const database = openMigratedDatabase();
	try {
		expect(() => insertWorkflowRun(database, "run-scheduled", "scheduled", null, null)).toThrow(
			/CHECK constraint failed/
		);
		expect(() => insertWorkflowRun(database, "run-awaiting-retry", "awaiting_retry", null, null)).toThrow(
			/CHECK constraint failed/
		);
		expect(() => insertWorkflowRun(database, "run-awaiting-task-retry", "awaiting_task_retry", null, null)).toThrow(
			/CHECK constraint failed/
		);
		expect(() => insertWorkflowRun(database, "run-scheduled-ok", "scheduled", 1000, null)).not.toThrow();
	} finally {
		database.close();
	}
});
