import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import type { WorkflowListCursor, WorkflowVersionListCursor } from "@aikirun/types/api/workflow";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { WorkflowSource } from "@aikirun/types/workflow";
import { and, desc, eq, inArray, lt, type SQL, sql } from "drizzle-orm";

import type { DaemonContext } from "../../../../middleware/context";
import { prefixRangeEnd } from "../../lib/prefix-range";
import type { PgDb } from "../provider";
import { workflow } from "../schema";

export type WorkflowRow = typeof workflow.$inferSelect;
export type WorkflowRowInsert = Omit<typeof workflow.$inferInsert, "nameLowercase">;
export type WorkflowIdentity = Pick<WorkflowRow, "namespaceId" | "source" | "name" | "versionId">;

export const createWorkflowRepository = (db: PgDb) => ({
	async getById(namespaceId: NamespaceId, id: string): Promise<WorkflowRow | null> {
		const result = await db
			.select()
			.from(workflow)
			.where(and(eq(workflow.namespaceId, namespaceId), eq(workflow.id, id)))
			.limit(1);
		return result[0] ?? null;
	},

	async getByIds(_context: DaemonContext, ids: NonEmptyArray<string>): Promise<WorkflowRow[]> {
		return db.select().from(workflow).where(inArray(workflow.id, ids));
	},

	async getByNameAndVersion(
		namespaceId: NamespaceId,
		filter: { name: string; versionId: string; source: WorkflowSource }
	): Promise<WorkflowRow | null> {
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

	async listByIdentities(identities: NonEmptyArray<WorkflowIdentity>): Promise<WorkflowRow[]> {
		const rows = identities.map(({ namespaceId, source, name, versionId }, index) => {
			if (index === 0) {
				return sql`(${namespaceId}::text, ${source}::workflow_source, ${name}::text, ${versionId}::text)`;
			}
			return sql`(${namespaceId}, ${source}, ${name}, ${versionId})`;
		});

		// A semi-join, so an identity listed twice still yields its row once.
		return db
			.select()
			.from(workflow)
			.where(
				sql`exists (
					select 1 from (VALUES ${sql.join(rows, sql`, `)}) AS v(namespace_id, source, name, version_id)
					where ${workflow.namespaceId} = v.namespace_id
						and ${workflow.source} = v.source
						and ${workflow.name} = v.name
						and ${workflow.versionId} = v.version_id
				)`
			);
	},

	async createIfMissing(entries: WorkflowRowInsert | NonEmptyArray<WorkflowRowInsert>): Promise<void> {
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

	async listByNameAndVersionPairs(
		namespaceId: NamespaceId,
		pairs: NonEmptyArray<{ name: string; versionId?: string; source: WorkflowSource }>
	): Promise<WorkflowRow[]> {
		const rows = pairs.map(({ name, versionId, source }, index) => {
			if (index === 0) {
				return sql`(${source}::workflow_source, ${name}::text, ${versionId ?? null}::text)`;
			}
			return sql`(${source}, ${name}, ${versionId ?? null})`;
		});

		// A pair without a version matches every version of that name.
		return db
			.select()
			.from(workflow)
			.where(
				and(
					eq(workflow.namespaceId, namespaceId),
					sql`exists (
						select 1 from (VALUES ${sql.join(rows, sql`, `)}) AS v(source, name, version_id)
						where ${workflow.source} = v.source
							and ${workflow.name} = v.name
							and (v.version_id is null or ${workflow.versionId} = v.version_id)
					)`
				)
			);
	},

	async listNames(
		namespaceId: NamespaceId,
		filter: { source: WorkflowSource; namePrefix?: string },
		page: { limit: number; cursor?: WorkflowListCursor }
	): Promise<Array<{ name: string }>> {
		// Sorted by the lowercased name, the same order the prefix match compares in. One index then
		// serves both, so a page starts at the cursor and stops after its last name.
		const nameLowercase = sql`${workflow.nameLowercase} COLLATE "C"`;
		return db
			.select({ name: workflow.name })
			.from(workflow)
			.where(
				and(
					eq(workflow.namespaceId, namespaceId),
					eq(workflow.source, filter.source),
					filter.namePrefix !== undefined ? namePrefixMatch(filter.namePrefix) : undefined,
					page.cursor !== undefined
						? sql`(${nameLowercase}, ${workflow.name}) > (${page.cursor.name.toLowerCase()}, ${page.cursor.name})`
						: undefined
				)
			)
			.groupBy(nameLowercase, workflow.name)
			.orderBy(nameLowercase, workflow.name)
			.limit(page.limit);
	},

	async listVersions(
		namespaceId: NamespaceId,
		filter: { source: WorkflowSource; name: string },
		page: { limit: number; cursor?: WorkflowVersionListCursor }
	): Promise<Array<{ id: string; versionId: string }>> {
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

export type WorkflowRepository = ReturnType<typeof createWorkflowRepository>;

// Every name starting with the prefix sorts between the prefix and prefixRangeEnd(prefix), so the
// match is one range read of idx_workflow_namespace_source_name_lowercase. LIKE reads that range only
// when Postgres plans the query knowing the prefix, which a prepared statement does not guarantee.
// The range holds only in code point order, hence the "C" collation on the index and on these comparisons.
function namePrefixMatch(namePrefix: string): SQL {
	const namePrefixLowercase = namePrefix.toLowerCase();
	const rangeStart = sql`${workflow.nameLowercase} COLLATE "C" >= ${namePrefixLowercase}`;
	const rangeEnd = prefixRangeEnd(namePrefixLowercase);
	if (rangeEnd === undefined) {
		return rangeStart;
	}
	return sql`${rangeStart} AND ${workflow.nameLowercase} COLLATE "C" < ${rangeEnd}`;
}
