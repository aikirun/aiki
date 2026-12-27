import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openSqliteClient } from "@aikirun/lib/db/sqlite";
import type { NamespaceId } from "@aikirun/types/namespace";
import { expect, test } from "vitest";

import { createWorkflowRunRepository } from "./workflow-run-repository";
import { createSqliteHandle } from "../provider";

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../migration");

test("listByFilters walks a string attribute's index in run order, unless a reference id finds the run", async () => {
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
		const repository = createWorkflowRunRepository(db);
		const filter: Parameters<typeof repository.listByFilters>[0] = {
			namespaceId: "namespace-1" as NamespaceId,
			attributes: [
				{ definitionId: "definition-1", name: "reviewed", type: "boolean", columnNumber: 1, value: true },
				{ definitionId: "definition-2", name: "customer", type: "string", columnNumber: 1, value: "abc" },
			],
		};
		await repository.listByFilters(filter, 50, 0, { order: "desc" });
		await repository.listByFilters({ ...filter, status: ["completed"] }, 50, 0, { order: "desc" });

		expect(plans).toHaveLength(4);
		for (const plan of plans.splice(0)) {
			expect(plan).toMatch(
				/^SEARCH workflow_run_attribute USING (COVERING )?INDEX idx_workflow_run_attribute_string_1 \(namespace_id=\? AND string_1=\?\)/
			);
			expect(plan).not.toContain("USE TEMP B-TREE FOR ORDER BY");
		}

		await repository.listByFilters({ ...filter, workflow: { ids: ["workflow-1"], referenceId: "order-1" } }, 50, 0, {
			order: "desc",
		});

		expect(plans).toHaveLength(2);
		for (const plan of plans) {
			expect(plan).toMatch(/^SEARCH workflow_run USING INDEX uqidx_workflow_run_workflow_reference /);
		}
	} finally {
		client.close();
	}
});
