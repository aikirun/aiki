import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openSqliteClient } from "@aikirun/lib/db/sqlite";
import type { NamespaceId } from "@aikirun/types/namespace";
import { expect, test } from "vitest";

import { createScheduleRepository } from "./schedule-repository";
import { createSqliteHandle } from "../provider";

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../migration");

test("listByFilters walks a namespace's schedules in id order from the cursor, with no filter, one status or one workflow", async () => {
	const client = await openSqliteClient({ provider: "sqlite", path: ":memory:" });
	try {
		const transaction = await client.transaction();
		for (const fileName of fs.readdirSync(migrationsDir).sort()) {
			if (fileName.endsWith(".sql")) {
				await transaction.executeScript(fs.readFileSync(path.join(migrationsDir, fileName), "utf8"));
			}
		}
		await transaction.commit();

		const plans: string[] = [];
		const db = createSqliteHandle({
			async execute(sql, params) {
				const { rows } = await client.execute(`EXPLAIN QUERY PLAN ${sql}`, params);
				plans.push(rows.map((row) => row.at(-1)).join("\n"));
				return client.execute(sql, params);
			},
		});
		const repository = createScheduleRepository(db);
		const namespaceId = "namespace-1" as NamespaceId;
		await repository.listByFilters(namespaceId, {}, { limit: 50 });
		await repository.listByFilters(namespaceId, {}, { limit: 50, cursor: { id: "schedule-1" } });
		await repository.listByFilters(namespaceId, { status: "paused" }, { limit: 50 });
		await repository.listByFilters(namespaceId, { status: "paused" }, { limit: 50, cursor: { id: "schedule-1" } });
		await repository.listByFilters(namespaceId, { workflowId: "workflow-1" }, { limit: 50 });
		await repository.listByFilters(
			namespaceId,
			{ workflowId: "workflow-1" },
			{ limit: 50, cursor: { id: "schedule-1" } }
		);

		expect(plans).toEqual([
			expect.stringMatching(/^SEARCH schedule USING INDEX idx_schedule_namespace_id \(namespace_id=\?\)\n/),
			expect.stringMatching(/^SEARCH schedule USING INDEX idx_schedule_namespace_id \(namespace_id=\? AND id>\?\)\n/),
			expect.stringMatching(
				/^SEARCH schedule USING INDEX idx_schedule_namespace_status_id \(namespace_id=\? AND status=\?\)\n/
			),
			expect.stringMatching(
				/^SEARCH schedule USING INDEX idx_schedule_namespace_status_id \(namespace_id=\? AND status=\? AND id>\?\)\n/
			),
			expect.stringMatching(
				/^SEARCH schedule USING INDEX idx_schedule_namespace_workflow_id \(namespace_id=\? AND workflow_id=\?\)$/m
			),
			expect.stringMatching(
				/^SEARCH schedule USING INDEX idx_schedule_namespace_workflow_id \(namespace_id=\? AND workflow_id=\? AND id>\?\)$/m
			),
		]);
		for (const plan of plans) {
			expect(plan).not.toContain("USE TEMP B-TREE FOR ORDER BY");
		}
	} finally {
		client.close();
	}
});
