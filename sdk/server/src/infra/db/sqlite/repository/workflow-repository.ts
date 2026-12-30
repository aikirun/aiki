import { asNonEmptyArray } from "@aikirun/lib/collection/array";
import { and, desc, eq, inArray, lt, type SQL, sql } from "drizzle-orm";

import { valuesTable } from "./lib/values-table";
import { prefixRangeEnd } from "../../lib/prefix-range";
import type { WorkflowRepository } from "../../types/workflow";
import type { SqliteDb } from "../provider";
import { workflow } from "../schema";

export const createWorkflowRepository = (db: SqliteDb): WorkflowRepository => ({
	async getById(namespaceId, id) {
		const result = await db
			.select()
			.from(workflow)
			.where(and(eq(workflow.namespaceId, namespaceId), eq(workflow.id, id)))
			.limit(1);
		return result[0] ?? null;
	},

	async getByIds(_context, ids) {
		return db.select().from(workflow).where(inArray(workflow.id, ids));
	},

	async getByNameAndVersion(namespaceId, filter) {
		const result = await db
			.select()
			.from(workflow)
			.where(
				and(
					eq(workflow.namespaceId, namespaceId),
					eq(workflow.source, filter.source),
					eq(workflow.name, filter.name),
					eq(workflow.versionId, filter.versionId)
				)
			)
			.limit(1);
		return result[0] ?? null;
	},

	async listByIdentities(identities) {
		const rows = asNonEmptyArray(
			identities.map(
				({ namespaceId, source, name, versionId }) => sql`(${namespaceId}, ${source}, ${name}, ${versionId})`
			)
		);

		// A semi-join, so an identity listed twice still yields its row once.
		return db
			.select()
			.from(workflow)
			.where(
				sql`exists (
					select 1 from ${valuesTable("v", ["namespace_id", "source", "name", "version_id"], rows)}
					where ${workflow.namespaceId} = v.namespace_id
						and ${workflow.source} = v.source
						and ${workflow.name} = v.name
						and ${workflow.versionId} = v.version_id
				)`
			);
	},

	async createIfMissing(entries) {
		await db
			.insert(workflow)
			.values(
				(Array.isArray(entries) ? entries : [entries]).map((entry) => ({
					...entry,
					nameLowercase: entry.name.toLowerCase(),
				}))
			)
			.onConflictDoNothing({ target: [workflow.namespaceId, workflow.source, workflow.name, workflow.versionId] });
	},

	async listByNameAndVersionPairs(namespaceId, pairs) {
		const rows = asNonEmptyArray(
			pairs.map(({ name, versionId, source }) => sql`(${source}, ${name}, ${versionId ?? null})`)
		);

		// A pair without a version matches every version of that name.
		return db
			.select()
			.from(workflow)
			.where(
				and(
					eq(workflow.namespaceId, namespaceId),
					sql`exists (
						select 1 from ${valuesTable("v", ["source", "name", "version_id"], rows)}
						where ${workflow.source} = v.source
							and ${workflow.name} = v.name
							and (v.version_id is null or ${workflow.versionId} = v.version_id)
					)`
				)
			);
	},

	async listNames(namespaceId, filter, page) {
		// Sorted by the lowercased name, the same order the prefix match compares in. One index then
		// serves both, so a page starts at the cursor and stops after its last name.
		return db
			.select({ name: workflow.name })
			.from(workflow)
			.where(
				and(
					eq(workflow.namespaceId, namespaceId),
					eq(workflow.source, filter.source),
					filter.namePrefix !== undefined ? namePrefixMatch(filter.namePrefix) : undefined,
					page.cursor !== undefined
						? sql`(${workflow.nameLowercase}, ${workflow.name}) > (${page.cursor.name.toLowerCase()}, ${page.cursor.name})`
						: undefined
				)
			)
			.groupBy(workflow.nameLowercase, workflow.name)
			.orderBy(workflow.nameLowercase, workflow.name)
			.limit(page.limit);
	},

	async listVersions(namespaceId, filter, page) {
		// Newest version first: ids are ulids, so id order is creation order.
		return db
			.select({ id: workflow.id, versionId: workflow.versionId })
			.from(workflow)
			.where(
				and(
					eq(workflow.namespaceId, namespaceId),
					eq(workflow.source, filter.source),
					eq(workflow.name, filter.name),
					page.cursor !== undefined ? lt(workflow.id, page.cursor.id) : undefined
				)
			)
			.orderBy(desc(workflow.id))
			.limit(page.limit);
	},
});

// Every name starting with the prefix sorts between the prefix and prefixRangeEnd(prefix), so the
// match is one range read of idx_workflow_namespace_source_name_lowercase. LIKE would not read it:
// SQLite uses an index for LIKE only on a NOCASE column. The range holds in code point order, the
// order SQLite compares text in by default.
function namePrefixMatch(namePrefix: string): SQL {
	const namePrefixLowercase = namePrefix.toLowerCase();
	const rangeStart = sql`${workflow.nameLowercase} >= ${namePrefixLowercase}`;
	const rangeEnd = prefixRangeEnd(namePrefixLowercase);
	if (rangeEnd === undefined) {
		return rangeStart;
	}
	return sql`${rangeStart} AND ${workflow.nameLowercase} < ${rangeEnd}`;
}
