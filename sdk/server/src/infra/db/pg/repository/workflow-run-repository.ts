import { isNonEmptyArray, type NonEmptyArray } from "@aikirun/lib/collection/array";
import type { AtMostOneProp, RequiredNonNullableProp } from "@aikirun/lib/object";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { WorkflowRunListCursor } from "@aikirun/types/api/workflow-run";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { WorkflowSource } from "@aikirun/types/workflow";
import type {
	TerminalWorkflowRunStatus,
	TimedWorkflowRunStatus,
	WaitingForSignalWorkflowRunStatus,
	WorkflowRunId,
	WorkflowRunOptions,
	WorkflowRunState,
	WorkflowRunStatus,
} from "@aikirun/types/workflow/run";
import { isTerminalWorkflowRunStatus, NON_TERMINAL_WORKFLOW_RUN_STATUSES } from "@aikirun/types/workflow/run";
import { and, between, desc, eq, gt, inArray, lt, lte, max, or, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

import { keysetStreamCursorFilter } from "./lib/keyset-stream";
import type { WorkflowRow } from "./workflow-repository";
import { type DefinedAttribute, getAttributeColumn } from "../../../../lib/attribute";
import type { KeysetStreamCursor } from "../../../../lib/keyset-stream";
import type { DaemonContext } from "../../../../middleware/context";
import { toWorkflowRunState } from "../../lib/state-transition-row";
import type { PgDb } from "../provider";
import {
	attributeDefinition,
	workflow,
	workflowRun,
	workflowRunAttribute,
	workflowRunOrTaskStateTransition,
} from "../schema";

export type WorkflowRunRow = typeof workflowRun.$inferSelect;
export type WorkflowRunRowInsert = typeof workflowRun.$inferInsert;

export type WorkflowRunUpdatesWithoutSignalWait =
	| {
			status: "awaiting_fix";
			latestStateTransitionId: string;
			nextAttemptAt: TimestampMs;
			now: TimestampMs;
	  }
	| ({
			status: Exclude<WorkflowRunStatus, WaitingForSignalWorkflowRunStatus | "awaiting_fix">;
			latestStateTransitionId: string;
	  } & AtMostOneProp<{ scheduledAt: TimestampMs; wakeupAt: TimestampMs; nextAttemptAt: TimestampMs }>);

export type UpdateWorkflowRunParams =
	| {
			waitForSignal: true;
			filter: { namespaceId: NamespaceId; id: WorkflowRunId; revision: number; signalSequence: number };
			updates: {
				latestStateTransitionId: string;
				onSignalSequenceMatch: { status: WaitingForSignalWorkflowRunStatus; timeoutAt: TimestampMs | null };
				onSignalSequenceMismatch: { status: "scheduled"; scheduledAt: TimestampMs };
			};
	  }
	| {
			waitForSignal: false;
			filter: { namespaceId: NamespaceId; id: WorkflowRunId; revision?: number };
			updates: WorkflowRunUpdatesWithoutSignalWait;
	  };

export type WorkflowRunListFilter = { namespaceId: NamespaceId; status?: WorkflowRunStatus } & (
	| { scheduleId?: string; workflowId?: undefined }
	| { workflowId?: string; scheduleId?: undefined }
);

export type WorkflowRunWithState = {
	run: Pick<
		WorkflowRunRow,
		| "id"
		| "status"
		| "revision"
		| "signalSequence"
		| "attempts"
		| "latestStateTransitionId"
		| "startedAwaitingFixAt"
		| "options"
		| "parentWorkflowRunId"
	>;
	state: WorkflowRunState;
};

export type WorkflowRunWithWorkflowAndState = {
	run: Pick<
		WorkflowRunRow,
		| "id"
		| "createdAt"
		| "revision"
		| "signalSequence"
		| "attempts"
		| "latestStateTransitionId"
		| "input"
		| "inputHash"
		| "clientHasherApplied"
		| "clientCodecApplied"
		| "definitionInputCodecApplied"
		| "referenceId"
		| "options"
		| "parentWorkflowRunId"
		| "scheduleId"
	>;
	workflow: Pick<WorkflowRow, "name" | "versionId" | "source">;
	state: WorkflowRunState;
};

export type ChildRunWithWorkflow = {
	run: Pick<WorkflowRunRow, "id" | "inputHash" | "referenceId" | "createdAt"> & {
		parentWorkflowRunRevision: number;
		parentWorkflowRunSequence: number;
	};
	workflow: Pick<WorkflowRow, "name" | "versionId">;
};

export interface WorkflowRunMeta {
	id: string;
	namespaceId: string;
	workflowId: string;
	revision: number;
	attempts: number;
	options: WorkflowRunOptions | null;
	latestStateTransitionId: string;
}

export interface DueWorkflowRun extends WorkflowRunMeta {
	dueAt: TimestampMs;
}

export interface DueAwaitingFixWorkflowRun extends DueWorkflowRun {
	startedAwaitingFixAt: TimestampMs | null;
}

const listedColumns = {
	id: workflowRun.id,
	status: workflowRun.status,
	referenceId: workflowRun.referenceId,
	createdAt: workflowRun.createdAt,
	name: workflow.name,
	versionId: workflow.versionId,
};

export const createWorkflowRunRepository = (db: PgDb) => ({
	async insert(input: WorkflowRunRowInsert | NonEmptyArray<WorkflowRunRowInsert>): Promise<void> {
		const values = Array.isArray(input) ? input : [input];
		await db.insert(workflowRun).values(values);
	},

	async insertIfMissing(input: RequiredNonNullableProp<WorkflowRunRowInsert, "referenceId">): Promise<boolean> {
		const insertedRuns = await db
			.insert(workflowRun)
			.values(input)
			.onConflictDoNothing()
			.returning({ id: workflowRun.id });
		return insertedRuns.length > 0;
	},

	async update(params: UpdateWorkflowRunParams): Promise<{ revision: number; signalSequence: number } | null> {
		const { filter } = params;
		const conditions = [eq(workflowRun.namespaceId, filter.namespaceId), eq(workflowRun.id, filter.id)];
		if (filter.revision !== undefined) {
			conditions.push(eq(workflowRun.revision, filter.revision));
		}

		if (params.waitForSignal) {
			const { filter, updates } = params;
			const { onSignalSequenceMatch, onSignalSequenceMismatch } = updates;
			const signalSequenceMatches = sql`${workflowRun.signalSequence} = ${filter.signalSequence}`;
			const timeoutAtIso =
				onSignalSequenceMatch.timeoutAt === null ? null : new Date(onSignalSequenceMatch.timeoutAt).toISOString();
			const scheduledAtIso = new Date(onSignalSequenceMismatch.scheduledAt).toISOString();

			const result = await db
				.update(workflowRun)
				.set({
					revision: sql`${workflowRun.revision} + 1`,
					latestStateTransitionId: updates.latestStateTransitionId,
					status: sql`CASE WHEN ${signalSequenceMatches} THEN ${onSignalSequenceMatch.status}::workflow_run_status ELSE ${onSignalSequenceMismatch.status}::workflow_run_status END`,
					timeoutAt: sql`CASE WHEN ${signalSequenceMatches} THEN ${timeoutAtIso}::timestamptz ELSE NULL END`,
					scheduledAt: sql`CASE WHEN ${signalSequenceMatches} THEN NULL ELSE ${scheduledAtIso}::timestamptz END`,
					wakeupAt: null,
					nextAttemptAt: null,
					startedAwaitingFixAt: null,
				})
				.where(and(...conditions))
				.returning({ revision: workflowRun.revision, signalSequence: workflowRun.signalSequence });

			return result[0] ?? null;
		}

		const { updates } = params;
		const result = await db
			.update(workflowRun)
			.set({
				revision: sql`${workflowRun.revision} + 1`,
				status: updates.status,
				latestStateTransitionId: updates.latestStateTransitionId,
				timeoutAt: null,
				scheduledAt: "scheduledAt" in updates ? updates.scheduledAt : null,
				wakeupAt: "wakeupAt" in updates ? updates.wakeupAt : null,
				nextAttemptAt: "nextAttemptAt" in updates ? updates.nextAttemptAt : null,
				startedAwaitingFixAt: computeStartedAwaitingFixAt(updates),
			})
			.where(and(...conditions))
			.returning({ revision: workflowRun.revision, signalSequence: workflowRun.signalSequence });

		const updatedRun = result[0];
		if (!updatedRun) {
			return null;
		}
		if (isTerminalWorkflowRunStatus(updates.status)) {
			await setTerminalWorkflowRunStatusOnAttributes(db, [filter.id], updates.status);
		}
		return updatedRun;
	},

	async incrementSignalSequence(filter: { namespaceId: NamespaceId; id: WorkflowRunId }) {
		const result = await db
			.update(workflowRun)
			.set({ signalSequence: sql`${workflowRun.signalSequence} + 1` })
			.from(workflowRunOrTaskStateTransition)
			.where(
				and(
					eq(workflowRun.namespaceId, filter.namespaceId),
					eq(workflowRun.id, filter.id),
					eq(workflowRunOrTaskStateTransition.id, workflowRun.latestStateTransitionId)
				)
			)
			.returning({
				run: {
					status: workflowRun.status,
					revision: workflowRun.revision,
					signalSequence: workflowRun.signalSequence,
				},
				stateTransitionId: workflowRunOrTaskStateTransition.id,
				state: workflowRunOrTaskStateTransition.state,
			});

		const row = result[0];
		if (!row) {
			return null;
		}
		return { run: row.run, state: toWorkflowRunState({ stateTransitionId: row.stateTransitionId, state: row.state }) };
	},

	async bulkIncrementSignalSequence(runs: NonEmptyArray<{ namespaceId: NamespaceId; id: WorkflowRunId }>) {
		const lockedRuns = lockRunsInDescendingIdOrder(
			db,
			inArray(
				workflowRun.id,
				runs.map((run) => run.id)
			)
		);
		const valueRows = runs.map(({ namespaceId, id }, index) => {
			if (index === 0) {
				return sql`(${namespaceId}::text, ${id}::text)`;
			}
			return sql`(${namespaceId}, ${id})`;
		});

		return db
			.with(lockedRuns)
			.update(workflowRun)
			.set({ signalSequence: sql`${workflowRun.signalSequence} + 1` })
			.from(sql`(VALUES ${sql.join(valueRows, sql`, `)}) AS v(namespace_id, id)`)
			.where(
				and(
					sql`${workflowRun.namespaceId} = v.namespace_id`,
					sql`${workflowRun.id} = v.id`,
					inArray(workflowRun.id, db.select({ id: lockedRuns.id }).from(lockedRuns))
				)
			)
			.returning({
				id: workflowRun.id,
				namespaceId: workflowRun.namespaceId,
				status: workflowRun.status,
				revision: workflowRun.revision,
				signalSequence: workflowRun.signalSequence,
				attempts: workflowRun.attempts,
				latestStateTransitionId: workflowRun.latestStateTransitionId,
				options: workflowRun.options,
			});
	},

	async exists(namespaceId: NamespaceId, id: string): Promise<boolean> {
		const result = await db
			.select({ id: workflowRun.id })
			.from(workflowRun)
			.where(and(eq(workflowRun.namespaceId, namespaceId), eq(workflowRun.id, id)))
			.limit(1);
		return result.length > 0;
	},

	async getById(filter: { namespaceId: NamespaceId; id: string }, options?: { lock?: "share" | "no key update" }) {
		const query = db
			.select({ id: workflowRun.id, revision: workflowRun.revision, status: workflowRun.status })
			.from(workflowRun)
			.where(and(eq(workflowRun.namespaceId, filter.namespaceId), eq(workflowRun.id, filter.id)))
			.limit(1);

		const result = options?.lock ? await query.for(options.lock) : await query;
		return result[0] ?? null;
	},

	async getByIdWithState(
		filter: { namespaceId: NamespaceId; id: string },
		options?: { lock?: "update" }
	): Promise<WorkflowRunWithState | null> {
		const conditions = and(eq(workflowRun.namespaceId, filter.namespaceId), eq(workflowRun.id, filter.id));

		// Locked in its own statement, so the read below starts after any wait and sees the latest transition.
		if (options?.lock) {
			await db.select({ id: workflowRun.id }).from(workflowRun).where(conditions).for(options.lock);
		}

		const result = await db
			.select({
				run: {
					id: workflowRun.id,
					status: workflowRun.status,
					revision: workflowRun.revision,
					signalSequence: workflowRun.signalSequence,
					attempts: workflowRun.attempts,
					latestStateTransitionId: workflowRun.latestStateTransitionId,
					startedAwaitingFixAt: workflowRun.startedAwaitingFixAt,
					options: workflowRun.options,
					parentWorkflowRunId: workflowRun.parentWorkflowRunId,
				},
				stateTransitionId: workflowRunOrTaskStateTransition.id,
				state: workflowRunOrTaskStateTransition.state,
			})
			.from(workflowRun)
			.innerJoin(
				workflowRunOrTaskStateTransition,
				eq(workflowRun.latestStateTransitionId, workflowRunOrTaskStateTransition.id)
			)
			.where(conditions)
			.limit(1);
		const row = result[0];
		if (!row) {
			return null;
		}
		return { run: row.run, state: toWorkflowRunState({ stateTransitionId: row.stateTransitionId, state: row.state }) };
	},

	async getByIdWithWorkflowAndState(filter: {
		namespaceId: NamespaceId;
		id: string;
		workflow?: { name: string; versionId: string };
	}): Promise<WorkflowRunWithWorkflowAndState | null> {
		const conditions = [eq(workflowRun.namespaceId, filter.namespaceId), eq(workflowRun.id, filter.id)];
		if (filter.workflow !== undefined) {
			conditions.push(eq(workflow.name, filter.workflow.name), eq(workflow.versionId, filter.workflow.versionId));
		}

		const result = await db
			.select({
				run: {
					id: workflowRun.id,
					createdAt: workflowRun.createdAt,
					revision: workflowRun.revision,
					signalSequence: workflowRun.signalSequence,
					attempts: workflowRun.attempts,
					latestStateTransitionId: workflowRun.latestStateTransitionId,
					input: workflowRun.input,
					inputHash: workflowRun.inputHash,
					clientHasherApplied: workflowRun.clientHasherApplied,
					clientCodecApplied: workflowRun.clientCodecApplied,
					definitionInputCodecApplied: workflowRun.definitionInputCodecApplied,
					referenceId: workflowRun.referenceId,
					options: workflowRun.options,
					parentWorkflowRunId: workflowRun.parentWorkflowRunId,
					scheduleId: workflowRun.scheduleId,
				},
				workflow: { name: workflow.name, versionId: workflow.versionId, source: workflow.source },
				stateTransitionId: workflowRunOrTaskStateTransition.id,
				state: workflowRunOrTaskStateTransition.state,
			})
			.from(workflowRun)
			.innerJoin(workflow, eq(workflowRun.workflowId, workflow.id))
			.innerJoin(
				workflowRunOrTaskStateTransition,
				eq(workflowRun.latestStateTransitionId, workflowRunOrTaskStateTransition.id)
			)
			.where(and(...conditions))
			.limit(1);

		const row = result[0];
		if (!row) {
			return null;
		}
		return {
			run: row.run,
			workflow: row.workflow,
			state: toWorkflowRunState({ stateTransitionId: row.stateTransitionId, state: row.state }),
		};
	},

	async getByReferenceWithWorkflowAndState(filter: {
		namespaceId: NamespaceId;
		name: string;
		versionId: string;
		source: WorkflowSource;
		referenceId: string;
	}) {
		const result = await db
			.select({
				run: {
					id: workflowRun.id,
					createdAt: workflowRun.createdAt,
					revision: workflowRun.revision,
					signalSequence: workflowRun.signalSequence,
					attempts: workflowRun.attempts,
					latestStateTransitionId: workflowRun.latestStateTransitionId,
					input: workflowRun.input,
					inputHash: workflowRun.inputHash,
					clientHasherApplied: workflowRun.clientHasherApplied,
					clientCodecApplied: workflowRun.clientCodecApplied,
					definitionInputCodecApplied: workflowRun.definitionInputCodecApplied,
					referenceId: workflowRun.referenceId,
					options: workflowRun.options,
					parentWorkflowRunId: workflowRun.parentWorkflowRunId,
					scheduleId: workflowRun.scheduleId,
				},
				workflow: { name: workflow.name, versionId: workflow.versionId, source: workflow.source },
				stateTransitionId: workflowRunOrTaskStateTransition.id,
				state: workflowRunOrTaskStateTransition.state,
			})
			.from(workflowRun)
			.innerJoin(workflow, eq(workflowRun.workflowId, workflow.id))
			.innerJoin(
				workflowRunOrTaskStateTransition,
				eq(workflowRun.latestStateTransitionId, workflowRunOrTaskStateTransition.id)
			)
			.where(
				and(
					eq(workflow.namespaceId, filter.namespaceId),
					eq(workflow.name, filter.name),
					eq(workflow.versionId, filter.versionId),
					eq(workflow.source, filter.source),
					eq(workflowRun.referenceId, filter.referenceId)
				)
			)
			.limit(1);

		const row = result[0];
		if (!row) {
			return null;
		}
		return {
			run: row.run,
			workflow: row.workflow,
			state: toWorkflowRunState({ stateTransitionId: row.stateTransitionId, state: row.state }),
		};
	},

	async listDueByIdsAndStatus(
		_context: DaemonContext,
		filter: { ids: NonEmptyArray<string>; status: TimedWorkflowRunStatus; dueBy: TimestampMs }
	) {
		return db
			.select({
				id: workflowRun.id,
				namespaceId: workflowRun.namespaceId,
				workflowId: workflowRun.workflowId,
				revision: workflowRun.revision,
				attempts: workflowRun.attempts,
				options: workflowRun.options,
				latestStateTransitionId: workflowRun.latestStateTransitionId,
				startedAwaitingFixAt: workflowRun.startedAwaitingFixAt,
			})
			.from(workflowRun)
			.where(
				and(
					inArray(workflowRun.id, filter.ids),
					eq(workflowRun.status, filter.status),
					lte(dueTimestampColumn(filter.status), filter.dueBy)
				)
			);
	},

	async getChildRuns(filter: {
		namespaceId: NamespaceId;
		id: string;
		childRunStatus?: NonEmptyArray<WorkflowRunStatus>;
	}) {
		// TODO: explore loading in chunks
		const conditions = [
			eq(workflowRun.namespaceId, filter.namespaceId),
			eq(workflowRun.parentWorkflowRunId, filter.id),
		];
		if (filter.childRunStatus) {
			conditions.push(inArray(workflowRun.status, filter.childRunStatus));
		}

		return db
			.select({ id: workflowRun.id, options: workflowRun.options })
			.from(workflowRun)
			.where(and(...conditions))
			.limit(10_000);
	},

	async getChildRunsWithWorkflow(filter: { namespaceId: NamespaceId; id: string }): Promise<ChildRunWithWorkflow[]> {
		// TODO: explore loading in chunks
		return db
			.select({
				run: {
					id: workflowRun.id,
					inputHash: workflowRun.inputHash,
					referenceId: workflowRun.referenceId,
					createdAt: workflowRun.createdAt,
					parentWorkflowRunRevision: sql<number>`${workflowRun.parentWorkflowRunRevision}`.mapWith(
						workflowRun.parentWorkflowRunRevision
					),
					parentWorkflowRunSequence: sql<number>`${workflowRun.parentWorkflowRunSequence}`.mapWith(
						workflowRun.parentWorkflowRunSequence
					),
				},
				workflow: { name: workflow.name, versionId: workflow.versionId },
			})
			.from(workflowRun)
			.innerJoin(workflow, eq(workflowRun.workflowId, workflow.id))
			.where(and(eq(workflowRun.namespaceId, filter.namespaceId), eq(workflowRun.parentWorkflowRunId, filter.id)))
			.limit(10_000);
	},

	async getLatestChildRunSequence(filter: {
		namespaceId: NamespaceId;
		id: string;
		revision: number;
	}): Promise<number | null> {
		const result = await db
			.select({ sequence: max(workflowRun.parentWorkflowRunSequence) })
			.from(workflowRun)
			.where(
				and(
					eq(workflowRun.namespaceId, filter.namespaceId),
					eq(workflowRun.parentWorkflowRunId, filter.id),
					eq(workflowRun.parentWorkflowRunRevision, filter.revision)
				)
			);
		return result[0]?.sequence ?? null;
	},

	async hasChildRuns(
		runs: NonEmptyArray<{ id: string }>,
		childRunStatus?: NonEmptyArray<WorkflowRunStatus>
	): Promise<Set<string>> {
		const conditions = [
			inArray(
				workflowRun.parentWorkflowRunId,
				runs.map((run) => run.id)
			),
		];
		if (childRunStatus) {
			conditions.push(inArray(workflowRun.status, childRunStatus));
		}

		const rows = await db
			.select({ parentWorkflowRunId: workflowRun.parentWorkflowRunId })
			.from(workflowRun)
			.where(and(...conditions))
			.groupBy(workflowRun.parentWorkflowRunId);

		const result = new Set<string>();
		for (const row of rows) {
			if (row.parentWorkflowRunId) {
				result.add(row.parentWorkflowRunId);
			}
		}
		return result;
	},

	async getByWorkflowAndReferenceId(filter: { namespaceId: NamespaceId; workflowId: string; referenceId: string }) {
		const result = await db
			.select({ id: workflowRun.id, inputHash: workflowRun.inputHash })
			.from(workflowRun)
			.where(
				and(
					eq(workflowRun.namespaceId, filter.namespaceId),
					eq(workflowRun.workflowId, filter.workflowId),
					eq(workflowRun.referenceId, filter.referenceId)
				)
			)
			.limit(1);
		return result[0] ?? null;
	},

	async listByWorkflowAndReferenceIdPairs(filter: {
		pairs: NonEmptyArray<{ namespaceId: NamespaceId; workflowId: string; referenceId: string }>;
		status?: NonEmptyArray<WorkflowRunStatus>;
	}) {
		const pairConditions = or(
			...filter.pairs.map(({ namespaceId, workflowId, referenceId }) =>
				and(
					eq(workflowRun.namespaceId, namespaceId),
					eq(workflowRun.workflowId, workflowId),
					eq(workflowRun.referenceId, referenceId)
				)
			)
		);
		const conditions = filter.status ? and(pairConditions, inArray(workflowRun.status, filter.status)) : pairConditions;

		return db
			.select({
				id: workflowRun.id,
				workflowId: workflowRun.workflowId,
				referenceId: workflowRun.referenceId,
				attempts: workflowRun.attempts,
				options: workflowRun.options,
			})
			.from(workflowRun)
			.where(conditions);
	},

	async listByFilters(
		filter: WorkflowRunListFilter,
		page: { limit: number; cursor?: WorkflowRunListCursor },
		sort: { order: "asc" | "desc" }
	) {
		const { namespaceId, scheduleId, workflowId, status } = filter;
		const { limit, cursor } = page;

		let listedBy: { column: PgColumn; value: string } = { column: workflowRun.namespaceId, value: namespaceId };
		if (scheduleId) {
			listedBy = { column: workflowRun.scheduleId, value: scheduleId };
		} else if (workflowId) {
			listedBy = { column: workflowRun.workflowId, value: workflowId };
		}

		const lastFilter = status ? { column: workflowRun.status, value: status } : listedBy;
		const comesAfterCursor = sort.order === "desc" ? lt : gt;
		const sortOrder = sql.raw(sort.order);

		return db
			.select(listedColumns)
			.from(workflowRun)
			.innerJoin(workflow, eq(workflowRun.workflowId, workflow.id))
			.where(
				and(
					// On the run, this would let Postgres pick the namespace's index.
					eq(workflow.namespaceId, namespaceId),
					status ? eq(listedBy.column, listedBy.value) : undefined,
					// With `=`, Postgres ignores this column in the order, and can pick an index without it.
					between(lastFilter.column, lastFilter.value, lastFilter.value),
					cursor ? comesAfterCursor(workflowRun.id, cursor.id) : undefined
				)
			)
			.orderBy(sql`${lastFilter.column} ${sortOrder}, ${workflowRun.id} ${sortOrder}`)
			.limit(limit);
	},

	async listByAttribute(
		filter: { namespaceId: NamespaceId; attribute: DefinedAttribute; status?: TerminalWorkflowRunStatus },
		page: { limit: number; cursor?: WorkflowRunListCursor },
		sort: { order: "asc" | "desc" }
	) {
		const { namespaceId, attribute, status } = filter;
		const { definitionId, name, type, columnNumber, value } = attribute;
		const { limit, cursor } = page;
		const comesAfterCursor = sort.order === "desc" ? lt : gt;
		const sortOrder = sql.raw(sort.order);

		// A name can be deleted after its definition was read, and its column given to another name.
		// A definition's column never changes, so one that still has its name still has that column.
		const unchangedDefinitionCount = db.$count(
			attributeDefinition,
			and(
				eq(attributeDefinition.namespaceId, namespaceId),
				eq(attributeDefinition.id, definitionId),
				eq(attributeDefinition.name, name)
			)
		);

		// Limited before the join, so that only the runs of this page are read.
		const matchingRun = db
			.select({ id: workflowRunAttribute.workflowRunId })
			.from(workflowRunAttribute)
			.where(
				and(
					eq(workflowRunAttribute.namespaceId, namespaceId),
					eq(workflowRunAttribute[getAttributeColumn(type, columnNumber)], value),
					status ? eq(workflowRunAttribute.terminalWorkflowRunStatus, status) : undefined,
					eq(unchangedDefinitionCount, 1),
					cursor ? comesAfterCursor(workflowRunAttribute.workflowRunId, cursor.id) : undefined
				)
			)
			.orderBy(sql`${workflowRunAttribute.workflowRunId} ${sortOrder}`)
			.limit(limit)
			.as("matching_run");

		return db
			.select(listedColumns)
			.from(matchingRun)
			.innerJoin(workflowRun, eq(workflowRun.id, matchingRun.id))
			.innerJoin(workflow, eq(workflowRun.workflowId, workflow.id))
			.where(eq(workflowRun.namespaceId, namespaceId))
			.orderBy(sql`${matchingRun.id} ${sortOrder}`);
	},

	async listDueScheduleRuns(
		_context: DaemonContext,
		dueBy: TimestampMs,
		limit: number,
		cursor?: KeysetStreamCursor
	): Promise<DueWorkflowRun[]> {
		return db
			.select({
				id: workflowRun.id,
				namespaceId: workflowRun.namespaceId,
				workflowId: workflowRun.workflowId,
				revision: workflowRun.revision,
				attempts: workflowRun.attempts,
				options: workflowRun.options,
				latestStateTransitionId: workflowRun.latestStateTransitionId,
				dueAt: sql<TimestampMs>`${workflowRun.scheduledAt}`.mapWith(workflowRun.scheduledAt),
			})
			.from(workflowRun)
			.where(
				and(
					eq(workflowRun.status, "scheduled"),
					lte(workflowRun.scheduledAt, dueBy),
					keysetStreamCursorFilter(workflowRun.scheduledAt, workflowRun.id, cursor)
				)
			)
			.orderBy(workflowRun.scheduledAt, workflowRun.id)
			.limit(limit);
	},

	async listSleepElapsedRuns(
		_context: DaemonContext,
		dueBy: TimestampMs,
		limit: number,
		cursor?: KeysetStreamCursor
	): Promise<DueWorkflowRun[]> {
		return db
			.select({
				id: workflowRun.id,
				namespaceId: workflowRun.namespaceId,
				workflowId: workflowRun.workflowId,
				revision: workflowRun.revision,
				attempts: workflowRun.attempts,
				options: workflowRun.options,
				latestStateTransitionId: workflowRun.latestStateTransitionId,
				dueAt: sql<TimestampMs>`${workflowRun.wakeupAt}`.mapWith(workflowRun.wakeupAt),
			})
			.from(workflowRun)
			.where(
				and(
					eq(workflowRun.status, "sleeping"),
					lte(workflowRun.wakeupAt, dueBy),
					keysetStreamCursorFilter(workflowRun.wakeupAt, workflowRun.id, cursor)
				)
			)
			.orderBy(workflowRun.wakeupAt, workflowRun.id)
			.limit(limit);
	},

	async listRetryableRuns(
		_context: DaemonContext,
		dueBy: TimestampMs,
		limit: number,
		cursor?: KeysetStreamCursor
	): Promise<DueWorkflowRun[]> {
		return db
			.select({
				id: workflowRun.id,
				namespaceId: workflowRun.namespaceId,
				workflowId: workflowRun.workflowId,
				revision: workflowRun.revision,
				attempts: workflowRun.attempts,
				options: workflowRun.options,
				latestStateTransitionId: workflowRun.latestStateTransitionId,
				dueAt: sql<TimestampMs>`${workflowRun.nextAttemptAt}`.mapWith(workflowRun.nextAttemptAt),
			})
			.from(workflowRun)
			.where(
				and(
					eq(workflowRun.status, "awaiting_retry"),
					lte(workflowRun.nextAttemptAt, dueBy),
					keysetStreamCursorFilter(workflowRun.nextAttemptAt, workflowRun.id, cursor)
				)
			)
			.orderBy(workflowRun.nextAttemptAt, workflowRun.id)
			.limit(limit);
	},

	async listTaskRetryableRuns(
		_context: DaemonContext,
		dueBy: TimestampMs,
		limit: number,
		cursor?: KeysetStreamCursor
	): Promise<DueWorkflowRun[]> {
		return db
			.select({
				id: workflowRun.id,
				namespaceId: workflowRun.namespaceId,
				workflowId: workflowRun.workflowId,
				revision: workflowRun.revision,
				attempts: workflowRun.attempts,
				options: workflowRun.options,
				latestStateTransitionId: workflowRun.latestStateTransitionId,
				dueAt: sql<TimestampMs>`${workflowRun.nextAttemptAt}`.mapWith(workflowRun.nextAttemptAt),
			})
			.from(workflowRun)
			.where(
				and(
					eq(workflowRun.status, "awaiting_task_retry"),
					lte(workflowRun.nextAttemptAt, dueBy),
					keysetStreamCursorFilter(workflowRun.nextAttemptAt, workflowRun.id, cursor)
				)
			)
			.orderBy(workflowRun.nextAttemptAt, workflowRun.id)
			.limit(limit);
	},

	async listFixableRuns(
		_context: DaemonContext,
		dueBy: TimestampMs,
		limit: number,
		cursor?: KeysetStreamCursor
	): Promise<DueAwaitingFixWorkflowRun[]> {
		return db
			.select({
				id: workflowRun.id,
				namespaceId: workflowRun.namespaceId,
				workflowId: workflowRun.workflowId,
				revision: workflowRun.revision,
				attempts: workflowRun.attempts,
				options: workflowRun.options,
				latestStateTransitionId: workflowRun.latestStateTransitionId,
				startedAwaitingFixAt: workflowRun.startedAwaitingFixAt,
				dueAt: sql<TimestampMs>`${workflowRun.nextAttemptAt}`.mapWith(workflowRun.nextAttemptAt),
			})
			.from(workflowRun)
			.where(
				and(
					eq(workflowRun.status, "awaiting_fix"),
					lte(workflowRun.nextAttemptAt, dueBy),
					keysetStreamCursorFilter(workflowRun.nextAttemptAt, workflowRun.id, cursor)
				)
			)
			.orderBy(workflowRun.nextAttemptAt, workflowRun.id)
			.limit(limit);
	},

	async listEventWaitTimedOutRuns(
		_context: DaemonContext,
		dueBy: TimestampMs,
		limit: number,
		cursor?: KeysetStreamCursor
	): Promise<DueWorkflowRun[]> {
		return db
			.select({
				id: workflowRun.id,
				namespaceId: workflowRun.namespaceId,
				workflowId: workflowRun.workflowId,
				revision: workflowRun.revision,
				attempts: workflowRun.attempts,
				options: workflowRun.options,
				latestStateTransitionId: workflowRun.latestStateTransitionId,
				dueAt: sql<TimestampMs>`${workflowRun.timeoutAt}`.mapWith(workflowRun.timeoutAt),
			})
			.from(workflowRun)
			.where(
				and(
					eq(workflowRun.status, "awaiting_event"),
					lte(workflowRun.timeoutAt, dueBy),
					keysetStreamCursorFilter(workflowRun.timeoutAt, workflowRun.id, cursor)
				)
			)
			.orderBy(workflowRun.timeoutAt, workflowRun.id)
			.limit(limit);
	},

	async listChildRunWaitTimedOutRuns(
		_context: DaemonContext,
		dueBy: TimestampMs,
		limit: number,
		cursor?: KeysetStreamCursor
	): Promise<DueWorkflowRun[]> {
		return db
			.select({
				id: workflowRun.id,
				namespaceId: workflowRun.namespaceId,
				workflowId: workflowRun.workflowId,
				revision: workflowRun.revision,
				attempts: workflowRun.attempts,
				options: workflowRun.options,
				latestStateTransitionId: workflowRun.latestStateTransitionId,
				dueAt: sql<TimestampMs>`${workflowRun.timeoutAt}`.mapWith(workflowRun.timeoutAt),
			})
			.from(workflowRun)
			.where(
				and(
					eq(workflowRun.status, "awaiting_child_workflow"),
					lte(workflowRun.timeoutAt, dueBy),
					keysetStreamCursorFilter(workflowRun.timeoutAt, workflowRun.id, cursor)
				)
			)
			.orderBy(workflowRun.timeoutAt, workflowRun.id)
			.limit(limit);
	},

	async bulkTransitionToScheduled(
		fromStatus: WaitingForSignalWorkflowRunStatus,
		scheduledAt: TimestampMs,
		runs: NonEmptyArray<{
			filter: { namespaceId: NamespaceId; id: string; revision: number };
			update: { stateTransitionId: string };
		}>
	): Promise<string[]> {
		const valueRows = runs.map(({ filter, update }, index) => {
			if (index === 0) {
				return sql`(${filter.namespaceId}::text, ${filter.id}::text, ${filter.revision}::integer, ${update.stateTransitionId}::text)`;
			}
			return sql`(${filter.namespaceId}, ${filter.id}, ${filter.revision}, ${update.stateTransitionId})`;
		});

		const result = await db
			.update(workflowRun)
			.set({
				status: "scheduled",
				revision: sql`${workflowRun.revision} + 1`,
				scheduledAt,
				wakeupAt: null,
				timeoutAt: null,
				nextAttemptAt: null,
				startedAwaitingFixAt: null,
				latestStateTransitionId: sql`v.state_transition_id`,
			})
			.from(sql`(VALUES ${sql.join(valueRows, sql`, `)}) AS v(namespace_id, id, revision, state_transition_id)`)
			.where(
				and(
					eq(workflowRun.status, fromStatus),
					sql`${workflowRun.namespaceId} = v.namespace_id`,
					sql`${workflowRun.id} = v.id`,
					sql`${workflowRun.revision} = v.revision`
				)
			)
			.returning({ id: workflowRun.id });

		return result.map((row) => row.id);
	},

	async bulkTransitionToQueued(
		_context: DaemonContext,
		fromStatus: TimedWorkflowRunStatus,
		runs: NonEmptyArray<{ filter: { id: string; revision: number }; update: { stateTransitionId: string } }>,
		options?: { incrementAttempts?: boolean }
	): Promise<Array<{ id: string; revision: number }>> {
		const lockedRuns = lockRunsInDescendingIdOrder(
			db,
			and(
				eq(workflowRun.status, fromStatus),
				inArray(
					workflowRun.id,
					runs.map(({ filter }) => filter.id)
				)
			)
		);
		const valueRows = runs.map(({ filter, update }, index) => {
			if (index === 0) {
				return sql`(${filter.id}::text, ${filter.revision}::integer, ${update.stateTransitionId}::text)`;
			}
			return sql`(${filter.id}, ${filter.revision}, ${update.stateTransitionId})`;
		});

		const result = await db
			.with(lockedRuns)
			.update(workflowRun)
			.set({
				status: "queued",
				revision: sql`${workflowRun.revision} + 1`,
				attempts: options?.incrementAttempts ? sql`${workflowRun.attempts} + 1` : workflowRun.attempts,
				scheduledAt: null,
				wakeupAt: null,
				timeoutAt: null,
				nextAttemptAt: null,
				latestStateTransitionId: sql`v.state_transition_id`,
			})
			.from(sql`(VALUES ${sql.join(valueRows, sql`, `)}) AS v(id, revision, state_transition_id)`)
			.where(
				and(
					eq(workflowRun.status, fromStatus),
					sql`${workflowRun.id} = v.id`,
					sql`${workflowRun.revision} = v.revision`,
					inArray(workflowRun.id, db.select({ id: lockedRuns.id }).from(lockedRuns))
				)
			)
			.returning({ id: workflowRun.id, revision: workflowRun.revision });

		return result;
	},

	async bulkTransitionToCancelledInNamespace(namespaceId: NamespaceId, runIds: NonEmptyArray<string>) {
		const lockedRuns = lockRunsInDescendingIdOrder(
			db,
			and(
				eq(workflowRun.namespaceId, namespaceId),
				inArray(workflowRun.id, runIds),
				inArray(workflowRun.status, NON_TERMINAL_WORKFLOW_RUN_STATUSES)
			)
		);

		const result = await db
			.with(lockedRuns)
			.update(workflowRun)
			.set({
				status: "cancelled",
				revision: sql`${workflowRun.revision} + 1`,
				scheduledAt: null,
				wakeupAt: null,
				timeoutAt: null,
				nextAttemptAt: null,
				startedAwaitingFixAt: null,
			})
			.where(
				and(
					eq(workflowRun.namespaceId, namespaceId),
					inArray(workflowRun.status, NON_TERMINAL_WORKFLOW_RUN_STATUSES),
					inArray(workflowRun.id, db.select({ id: lockedRuns.id }).from(lockedRuns))
				)
			)
			.returning({
				id: workflowRun.id,
				revision: workflowRun.revision,
				attempts: workflowRun.attempts,
				options: workflowRun.options,
				parentWorkflowRunId: workflowRun.parentWorkflowRunId,
			});

		const cancelledRunIds = result.map(({ id }) => id);
		if (isNonEmptyArray(cancelledRunIds)) {
			await setTerminalWorkflowRunStatusOnAttributes(db, cancelledRunIds, "cancelled");
		}

		return result;
	},

	async bulkTransitionToCancelled(_context: DaemonContext, runIds: NonEmptyArray<string>) {
		const lockedRuns = lockRunsInDescendingIdOrder(
			db,
			and(inArray(workflowRun.id, runIds), inArray(workflowRun.status, NON_TERMINAL_WORKFLOW_RUN_STATUSES))
		);

		const result = await db
			.with(lockedRuns)
			.update(workflowRun)
			.set({
				status: "cancelled",
				revision: sql`${workflowRun.revision} + 1`,
				scheduledAt: null,
				wakeupAt: null,
				timeoutAt: null,
				nextAttemptAt: null,
				startedAwaitingFixAt: null,
			})
			.where(
				and(
					inArray(workflowRun.status, NON_TERMINAL_WORKFLOW_RUN_STATUSES),
					inArray(workflowRun.id, db.select({ id: lockedRuns.id }).from(lockedRuns))
				)
			)
			.returning({
				id: workflowRun.id,
				namespaceId: workflowRun.namespaceId,
				revision: workflowRun.revision,
				attempts: workflowRun.attempts,
				options: workflowRun.options,
				parentWorkflowRunId: workflowRun.parentWorkflowRunId,
			});

		const cancelledRunIds = result.map(({ id }) => id);
		if (isNonEmptyArray(cancelledRunIds)) {
			await setTerminalWorkflowRunStatusOnAttributes(db, cancelledRunIds, "cancelled");
		}

		return result;
	},

	async bulkTransitionToStalled(
		_context: DaemonContext,
		fromStatuses: NonEmptyArray<"queued" | "running">,
		runIds: NonEmptyArray<string>
	) {
		const lockedRuns = lockRunsInDescendingIdOrder(
			db,
			and(inArray(workflowRun.id, runIds), inArray(workflowRun.status, fromStatuses))
		);

		const result = await db
			.with(lockedRuns)
			.update(workflowRun)
			.set({
				status: "stalled",
				revision: sql`${workflowRun.revision} + 1`,
				scheduledAt: null,
				wakeupAt: null,
				timeoutAt: null,
				nextAttemptAt: null,
				startedAwaitingFixAt: null,
			})
			.where(
				and(
					inArray(workflowRun.status, fromStatuses),
					inArray(workflowRun.id, db.select({ id: lockedRuns.id }).from(lockedRuns))
				)
			)
			.returning({
				id: workflowRun.id,
				namespaceId: workflowRun.namespaceId,
				revision: workflowRun.revision,
				attempts: workflowRun.attempts,
			});

		return result;
	},

	async bulkTransitionAwaitingFixToStalled(
		_context: DaemonContext,
		runs: NonEmptyArray<{ id: string; revision: number }>
	) {
		const lockedRuns = lockRunsInDescendingIdOrder(
			db,
			and(
				eq(workflowRun.status, "awaiting_fix"),
				inArray(
					workflowRun.id,
					runs.map(({ id }) => id)
				)
			)
		);
		const valueRows = runs.map(({ id, revision }, index) => {
			if (index === 0) {
				return sql`(${id}::text, ${revision}::integer)`;
			}
			return sql`(${id}, ${revision})`;
		});

		const result = await db
			.with(lockedRuns)
			.update(workflowRun)
			.set({
				status: "stalled",
				revision: sql`${workflowRun.revision} + 1`,
				scheduledAt: null,
				wakeupAt: null,
				timeoutAt: null,
				nextAttemptAt: null,
				startedAwaitingFixAt: null,
			})
			.from(sql`(VALUES ${sql.join(valueRows, sql`, `)}) AS v(id, revision)`)
			.where(
				and(
					eq(workflowRun.status, "awaiting_fix"),
					sql`${workflowRun.id} = v.id`,
					sql`${workflowRun.revision} = v.revision`,
					inArray(workflowRun.id, db.select({ id: lockedRuns.id }).from(lockedRuns))
				)
			)
			.returning({
				id: workflowRun.id,
				namespaceId: workflowRun.namespaceId,
				revision: workflowRun.revision,
				attempts: workflowRun.attempts,
			});

		return result;
	},

	async bulkLock(_context: DaemonContext, runIds: NonEmptyArray<string>): Promise<void> {
		await db
			.select({ id: workflowRun.id })
			.from(workflowRun)
			.where(inArray(workflowRun.id, runIds))
			// Locks from the highest id to the lowest whatever order runIds come in, to prevent deadlock
			// from concurrent transaction locking in the opposite order
			.orderBy(desc(workflowRun.id))
			.for("update");
	},

	async bulkReleaseToQueued(_context: DaemonContext, runIds: NonEmptyArray<string>) {
		const result = await db
			.update(workflowRun)
			.set({
				status: "queued",
				revision: sql`${workflowRun.revision} + 1`,
				scheduledAt: null,
				wakeupAt: null,
				timeoutAt: null,
				nextAttemptAt: null,
			})
			.where(and(inArray(workflowRun.id, runIds), eq(workflowRun.status, "running")))
			.returning({
				id: workflowRun.id,
				namespaceId: workflowRun.namespaceId,
				revision: workflowRun.revision,
				attempts: workflowRun.attempts,
			});

		return result;
	},

	// Sets the pointer for whatever run ids it is given, with no guard of its own.
	// Call it in the same transaction as the guarded bulk transition that returned these ids:
	// that transition's row locks keep the runs unchanged until this write commits with it.
	async bulkSetLatestStateTransitionId(
		runs: NonEmptyArray<{ filter: { namespaceId: NamespaceId; id: string }; update: { stateTransitionId: string } }>
	): Promise<void> {
		const valueRows = runs.map(({ filter, update }, index) => {
			if (index === 0) {
				return sql`(${filter.namespaceId}::text, ${filter.id}::text, ${update.stateTransitionId}::text)`;
			}
			return sql`(${filter.namespaceId}, ${filter.id}, ${update.stateTransitionId})`;
		});

		await db
			.update(workflowRun)
			.set({
				latestStateTransitionId: sql`v.state_transition_id`,
			})
			.from(sql`(VALUES ${sql.join(valueRows, sql`, `)}) AS v(namespace_id, id, state_transition_id)`)
			.where(sql`${workflowRun.namespaceId} = v.namespace_id AND ${workflowRun.id} = v.id`);
	},
});

export type WorkflowRunRepository = ReturnType<typeof createWorkflowRunRepository>;

function dueTimestampColumn(status: TimedWorkflowRunStatus) {
	switch (status) {
		case "scheduled":
			return workflowRun.scheduledAt;
		case "sleeping":
			return workflowRun.wakeupAt;
		case "awaiting_retry":
		case "awaiting_task_retry":
		case "awaiting_fix":
			return workflowRun.nextAttemptAt;
		case "awaiting_event":
		case "awaiting_child_workflow":
			return workflowRun.timeoutAt;
		default:
			return status satisfies never;
	}
}

async function setTerminalWorkflowRunStatusOnAttributes(
	db: PgDb,
	runIds: NonEmptyArray<string>,
	status: TerminalWorkflowRunStatus
): Promise<void> {
	await db
		.update(workflowRunAttribute)
		.set({ terminalWorkflowRunStatus: status })
		.where(inArray(workflowRunAttribute.workflowRunId, runIds));
}

// An update locks rows in whatever order Postgres reads them, whatever order they are listed in, so
// two updates of the same runs can deadlock. An update that locks its runs through this first
// takes them from the highest id to the lowest. A child's id is higher than its parent's, so this is also
// the order in which a run that ends locks itself and then its parent.
function lockRunsInDescendingIdOrder(db: PgDb, filter: SQL | undefined) {
	return db.$with("locked_run").as(
		db
			.select({ id: workflowRun.id })
			.from(workflowRun)
			.where(filter)
			.orderBy(desc(workflowRun.id))
			// The lock an update takes. "update" would also block inserts of rows that refer to the run.
			.for("no key update")
	);
}

/**
 * The value `started_awaiting_fix_at` gets when a run moves to a new status:
 * - `awaiting_fix` sets it to now, unless it is already set.
 * - `queued` and `running` leave it as it is. A recheck goes through both, and if the error is still there,
 *   the run returns to `awaiting_fix` and its next wait is measured from the original time.
 * - Every other status clears it, because the run is no longer waiting for that fix.
 */
function computeStartedAwaitingFixAt(updates: WorkflowRunUpdatesWithoutSignalWait) {
	switch (updates.status) {
		case "awaiting_fix":
			return sql`COALESCE(${workflowRun.startedAwaitingFixAt}, ${new Date(updates.now).toISOString()}::timestamptz)`;
		case "queued":
		case "running":
			return workflowRun.startedAwaitingFixAt;
		case "scheduled":
		case "paused":
		case "sleeping":
		case "awaiting_retry":
		case "awaiting_task_retry":
		case "stalled":
		case "cancelled":
		case "completed":
		case "failed":
			return null;
		default:
			return updates satisfies never;
	}
}
