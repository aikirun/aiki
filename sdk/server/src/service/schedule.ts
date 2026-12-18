import { isNonEmptyArray, type NonEmptyArray } from "@aikirun/lib/collection/array";
import { hashInput } from "@aikirun/lib/crypto";
import { NotFoundError, ValidationError } from "@aikirun/lib/error";
import { MAX_TIMESTAMP_MS, type TimestampMs } from "@aikirun/lib/timestamp";
import type { ScheduleActivateRequestV1, ScheduleListRequestV1 } from "@aikirun/types/api/schedule";
import type { Hash } from "@aikirun/types/infra/hasher";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { OpaquePayload } from "@aikirun/types/payload";
import type { CronScheduleSpec, Schedule, ScheduleSpec } from "@aikirun/types/schedule";
import type { WorkflowName, WorkflowSource, WorkflowVersionId } from "@aikirun/types/workflow";
import type { WorkflowRunOptions } from "@aikirun/types/workflow/run";
import { CronExpressionParser } from "cron-parser";
import { ulid } from "ulidx";

import { transitionScheduleInTx, writeScheduleStateInTx } from "./state-machine/schedule";
import { getOrCreateWorkflowInTx } from "./workflow";
import { ScheduleConflictError } from "../errors";
import type { Repositories, TxRepositories } from "../infra/db/types";
import type { ScheduleRow } from "../infra/db/types/schedule";
import type { ImminentTimerQueue } from "../infra/timer/imminent-timer-queue";
import { type CandidateHashes, candidateHashes, nextHashes } from "../lib/hash";

export function getReferenceId(scheduleId: string, occurrence: number) {
	return `schedule:${scheduleId}:${occurrence}`;
}

export interface DueOccurrences {
	/** Occurrences due at or before `now`, oldest first. */
	occurrences: NonEmptyArray<number>;
	/** The occurrence after the last one returned. Still due when the cap cut the count short. */
	nextRunAt: number;
}

interface OccurrenceRange {
	/** Occurrences in the range, oldest first. */
	occurrences: NonEmptyArray<number>;
	/** The first occurrence after the last one returned. */
	next: number;
}

/**
 * Every occurrence of `spec` between `from` and `to`, both inclusive, up to `limit` of them. `from` is
 * the schedule's next run and the first occurrence. After it, interval occurrences fall every `everyMs`,
 * while cron occurrences are the times the expression matches, except on the days the clocks change in the
 * spec's timezone: when they go forward from 02:00 to 03:00, a 02:30 occurrence is at 03:30, and when they
 * go back from 02:00 to 01:00, a 01:30 occurrence counts once. Returns null when the range holds no occurrence.
 */
function getOccurrencesBetween(params: {
	spec: ScheduleSpec;
	from: number;
	to: number;
	limit: number;
}): OccurrenceRange | null {
	const { spec, from, to, limit } = params;

	const occurrences: number[] = [];
	let next: number;

	if (spec.type === "cron") {
		// When the clocks go forward from 02:00 to 03:00, a 02:30 occurrence is at 03:30. prev() never returns
		// that 03:30, and next() returns it only from a cursor before 02:00. prev() is strict, so the cursor starts
		// 1 ms after `from`, and prev() returns `from` itself. When `from` is a 03:30 like this one, prev() returns
		// the occurrence before 02:00 instead, and next() walks forward from there to `from`.
		const parsed = CronExpressionParser.parse(spec.expression, {
			currentDate: new Date(from + 1),
			tz: spec.timezone,
		});
		next = parsed.prev().getTime();
		while (next < from) {
			next = parsed.next().getTime();
		}
		while (next <= to && occurrences.length < limit) {
			occurrences.push(next);
			next = parsed.next().getTime();
		}
	} else {
		next = from;
		while (next <= to && occurrences.length < limit) {
			occurrences.push(next);
			next += spec.everyMs;
		}
	}

	if (!isNonEmptyArray(occurrences)) {
		return null;
	}
	return { occurrences, next };
}

/**
 * The last occurrence of `spec` between `from` and `to`, both inclusive. `from` is the schedule's next
 * run and the first occurrence. After it, interval occurrences fall every `everyMs`, and cron occurrences
 * are the times the expression matches, except on the days the clocks change in the spec's timezone: when
 * they go forward from 02:00 to 03:00, a 02:30 occurrence is at 03:30, and when they go back from 02:00
 * to 01:00, a 01:30 occurrence counts once. Returns null when the range holds no occurrence.
 */
function getLastOccurrenceBetween(params: { spec: ScheduleSpec; from: number; to: number }): OccurrenceRange | null {
	const { spec, from, to } = params;

	if (from > to) {
		return null;
	}

	if (spec.type === "cron") {
		// prev() is strict, so the cursor starts one millisecond past `to` to count an occurrence at `to` itself.
		const parsed = CronExpressionParser.parse(spec.expression, {
			currentDate: new Date(to + 1),
			tz: spec.timezone,
		});
		let last = parsed.prev().getTime();
		let next = parsed.next().getTime();
		// When the clocks go forward from 02:00 to 03:00, a 02:30 occurrence is at 03:30, and prev() from 1 ms
		// after `to` skips that 03:30 and returns an occurrence before 02:00. next() from there returns the 03:30,
		// so next() walks forward from what prev() returned until it passes `to`.
		while (next <= to) {
			last = next;
			next = parsed.next().getTime();
		}
		if (last < from) {
			return null;
		}
		return { occurrences: [last], next };
	}

	const intervalsPassed = Math.floor((to - from) / spec.everyMs);
	const last = from + intervalsPassed * spec.everyMs;
	return { occurrences: [last], next: last + spec.everyMs };
}

/**
 * What a schedule owes as of `now`, counted from its next run and at most `maxOccurrences` of it,
 * and when it runs after that. Returns null while the next run is still ahead.
 */
export function getDueOccurrences(params: {
	schedule: Pick<Schedule, "spec" | "nextRunAt">;
	now: number;
	maxOccurrences: number;
}): DueOccurrences | null {
	const { schedule, now, maxOccurrences } = params;

	const { spec, nextRunAt } = schedule;
	const overlapPolicy = spec.overlapPolicy ?? "skip";
	const range =
		overlapPolicy === "allow"
			? getOccurrencesBetween({ spec, from: nextRunAt, to: now, limit: maxOccurrences })
			: getLastOccurrenceBetween({ spec, from: nextRunAt, to: now });
	if (!range) {
		return null;
	}
	return { occurrences: range.occurrences, nextRunAt: range.next };
}

export function getNextOccurrence(spec: ScheduleSpec, anchor: number): number {
	if (spec.type === "cron") {
		// The first run is found the way getDueOccurrences finds occurrences: prev() from 1 ms after `anchor`,
		// then next() until it passes `anchor`. next() from `anchor` alone goes wrong on the days the clocks change:
		// - Clocks go forward from 02:00 to 03:00: next() from 03:10 skips that day's 02:30, which is at 03:30.
		//   prev() from 03:10 returns the day before's 02:30, and next() from there returns the 03:30.
		// - Clocks go back from 02:00 to 01:00: next() from the second 01:00 returns the second 01:30, which
		//   prev() skips in cron-parser 5.10.7, so getDueOccurrences would never find it. prev() from the second
		//   01:00 returns the first 01:30, and next() from there returns the next day's 01:30.
		const parsed = CronExpressionParser.parse(spec.expression, {
			currentDate: new Date(anchor + 1),
			tz: spec.timezone,
		});
		let next = parsed.prev().getTime();
		while (next <= anchor) {
			next = parsed.next().getTime();
		}
		return next;
	}

	return anchor + spec.everyMs;
}

export interface ScheduleServiceDeps {
	repos: Repositories;
	imminentTimerQueue?: ImminentTimerQueue;
}

export const createScheduleService = ({ repos, imminentTimerQueue }: ScheduleServiceDeps) => ({
	async activateSchedule(
		namespaceId: NamespaceId,
		request: ScheduleActivateRequestV1
	): Promise<{ schedule: Schedule }> {
		if (request.spec.type === "cron") {
			assertIsValidCronSpec(request.spec);
		} else if (Date.now() + request.spec.everyMs > MAX_TIMESTAMP_MS) {
			throw new ValidationError("The interval is too long: the first run would be after the year 9999");
		}
		const definitionHashes = await hashScheduleDefinitions(request);
		return repos.transaction(async (txRepos) =>
			activateScheduleInTx(namespaceId, request, definitionHashes, txRepos, imminentTimerQueue)
		);
	},

	async getScheduleById(namespaceId: NamespaceId, id: string) {
		const result = await repos.schedule.getByIdWithWorkflow(namespaceId, id);
		if (!result) {
			throw new NotFoundError(`Schedule not found: ${id}`);
		}
		const runCount = await repos.workflowRun.getRunCount(namespaceId, result.schedule.id);
		return { schedule: scheduleRowToDomain(result.schedule, result.workflow), runCount };
	},

	async getScheduleByReferenceId(namespaceId: NamespaceId, referenceId: string) {
		const result = await repos.schedule.getByReferenceIdWithWorkflow(namespaceId, referenceId);
		if (!result) {
			throw new NotFoundError(`Schedule not found with referenceId: ${referenceId}`);
		}
		const runCount = await repos.workflowRun.getRunCount(namespaceId, result.schedule.id);
		return { schedule: scheduleRowToDomain(result.schedule, result.workflow), runCount };
	},

	async listSchedules(
		namespaceId: NamespaceId,
		filters: ScheduleListRequestV1["filters"],
		limit: number,
		offset: number
	) {
		let workflowIds: string[] | undefined;
		if (isNonEmptyArray(filters?.workflows)) {
			const workflows = await repos.workflow.listByNameAndVersionPairs(namespaceId, filters.workflows);
			workflowIds = workflows.map((row) => row.id);
			if (workflowIds.length === 0) {
				return { schedules: [], total: 0 };
			}
		}

		const { rows: schedules, total } = await repos.schedule.listByFilters(
			namespaceId,
			{
				id: filters?.id,
				referenceId: filters?.referenceId,
				status: filters?.status,
				workflowIds,
			},
			limit,
			offset
		);

		const scheduleIds = schedules.map((r) => r.schedule.id);
		if (!isNonEmptyArray(scheduleIds)) {
			return { schedules: [], total };
		}
		const runCountsByScheduleId = await repos.workflowRun.getRunCounts(namespaceId, scheduleIds);

		return {
			schedules: schedules.map(({ schedule, workflow }) => ({
				schedule: scheduleRowToDomain(schedule, workflow),
				runCount: runCountsByScheduleId.get(schedule.id) ?? 0,
			})),
			total,
		};
	},

	async pauseSchedule(namespaceId: NamespaceId, id: string): Promise<void> {
		await repos.transaction((txRepos) =>
			transitionScheduleInTx(txRepos, { namespaceId, id, state: { status: "paused" } }, imminentTimerQueue)
		);
	},

	async resumeSchedule(namespaceId: NamespaceId, id: string): Promise<void> {
		await repos.transaction((txRepos) =>
			transitionScheduleInTx(
				txRepos,
				{
					namespaceId,
					id,
					state: { status: "active", reason: "resumed" },
				},
				imminentTimerQueue
			)
		);
	},

	async deactivateSchedule(namespaceId: NamespaceId, id: string): Promise<void> {
		await repos.transaction((txRepos) =>
			transitionScheduleInTx(txRepos, { namespaceId, id, state: { status: "inactive" } }, imminentTimerQueue)
		);
	},
});

export type ScheduleService = ReturnType<typeof createScheduleService>;

/** The definition hash under each rotation the request's input hash carries. */
async function hashScheduleDefinitions(request: ScheduleActivateRequestV1): Promise<Hash> {
	const { workflowName, workflowVersionId, workflowRunInputHash, workflowRunOptions, spec } = request;
	const hashDefinition = (inputHash: string) =>
		// insecure hashing is safe here as workflowRunInputHash already has keyed hashing
		hashInput({
			workflowName,
			workflowVersionId,
			spec,
			workflowRunInputHash: inputHash,
			workflowRunOptions,
		});

	const [currentHash, deprecatedHashes, nextDefinitionHashes] = await Promise.all([
		hashDefinition(workflowRunInputHash.value),
		Promise.all((workflowRunInputHash.deprecatedValues ?? []).map(hashDefinition)),
		Promise.all(nextHashes(workflowRunInputHash).map(hashDefinition)),
	]);

	return { value: currentHash, deprecatedValues: deprecatedHashes, nextValues: nextDefinitionHashes };
}

interface SchedulePayload {
	workflowRunInput: OpaquePayload | null;
	workflowRunInputHash: string;
	clientHasherApplied: boolean;
	clientCodecApplied: boolean;
	definitionInputCodecApplied: boolean;
	definitionHash: string;
}

async function activateScheduleInTx(
	namespaceId: NamespaceId,
	request: ScheduleActivateRequestV1,
	definitionHashes: Hash,
	txRepos: TxRepositories,
	imminentTimerQueue: ImminentTimerQueue | undefined
) {
	const { workflowName, workflowVersionId, workflowRunOptions, spec, options } = request;
	const currentDefinitionHash = definitionHashes.value;
	// The activating client computed these together, with its own codec and keys, so they are
	// always stored together: a row mixing one client's input with another's hash or declaration
	// would mint runs whose input does not decode.
	const payload: SchedulePayload = {
		workflowRunInput: request.workflowRunInput ?? null,
		workflowRunInputHash: request.workflowRunInputHash.value,
		clientHasherApplied: request.clientHasherApplied,
		clientCodecApplied: request.clientCodecApplied,
		definitionInputCodecApplied: request.definitionInputCodecApplied ?? false,
		definitionHash: currentDefinitionHash,
	};

	const referenceId = options?.reference?.id;
	const conflictPolicy = options?.reference?.conflictPolicy ?? "error";
	const candidateDefinitionHashes = candidateHashes(definitionHashes);
	const now = Date.now();
	const nextRunAt = getNextOccurrence(spec, now) as TimestampMs;

	let existingSchedule = await getScheduleByReferenceOrDefinitionForUpdate(txRepos, {
		namespaceId,
		referenceId,
		candidateDefinitionHashes,
	});
	if (!existingSchedule) {
		const workflowRow = await getOrCreateWorkflowInTx(
			{
				namespaceId,
				name: workflowName as WorkflowName,
				versionId: workflowVersionId as WorkflowVersionId,
				source: "user",
			},
			txRepos
		);
		const createdSchedule = await createSchedule(
			txRepos,
			{ namespaceId, workflowId: workflowRow.id, spec, payload, referenceId, workflowRunOptions, nextRunAt },
			imminentTimerQueue
		);
		if (createdSchedule) {
			return {
				schedule: scheduleRowToDomain(createdSchedule, {
					workflowSource: workflowRow.source,
					workflowName,
					workflowVersionId,
				}),
			};
		}

		// The insert added nothing: another activation created a schedule with this definition or
		// reference id after the lookup above, and this lookup finds it.
		existingSchedule = await getScheduleByReferenceOrDefinitionForUpdate(txRepos, {
			namespaceId,
			referenceId,
			candidateDefinitionHashes,
		});
		if (!existingSchedule) {
			throw new Error(`Failed to get or create schedule with definition ${currentDefinitionHash}`);
		}
	}

	if (referenceId !== undefined) {
		const existingReferenceId = existingSchedule.referenceId;

		if (existingReferenceId !== null && existingReferenceId !== referenceId) {
			// The requested definition already has a schedule under a different reference id.
			throw new ScheduleConflictError({ definitionHash: currentDefinitionHash, referenceId });
		}

		if (
			existingReferenceId === referenceId &&
			!candidateDefinitionHashes.all.includes(existingSchedule.definitionHash)
		) {
			if (conflictPolicy === "error") {
				throw new ScheduleConflictError({ definitionHash: currentDefinitionHash, referenceId });
			}
			conflictPolicy satisfies "return_existing";
			return { schedule: await scheduleRowToDomainInTx(txRepos, namespaceId, existingSchedule) };
		}
	}

	const schedule = await activateExistingSchedule(
		txRepos,
		{
			namespaceId,
			existing: existingSchedule,
			payload,
			nextDefinitionHashes: definitionHashes.nextValues ?? [],
			referenceIdToAttach: existingSchedule.referenceId === null ? referenceId : undefined,
			nextRunAt,
		},
		imminentTimerQueue
	);

	return { schedule: await scheduleRowToDomainInTx(txRepos, namespaceId, schedule) };
}

async function activateExistingSchedule(
	txRepos: TxRepositories,
	params: {
		namespaceId: NamespaceId;
		existing: ScheduleRow;
		payload: SchedulePayload;
		nextDefinitionHashes: string[];
		referenceIdToAttach?: string;
		nextRunAt: TimestampMs;
	},
	imminentTimerQueue: ImminentTimerQueue | undefined
): Promise<ScheduleRow> {
	// The caller locks the matching schedule before entering this function. A reference is supplied
	// only after the locked lookup confirmed the schedule has none, so attaching it cannot
	// overwrite a reference assigned by another activation.
	const { existing, payload } = params;
	// A paused schedule stays paused: only `resume` ends a pause.
	const needsReactivation = existing.status === "inactive";

	// An announced next hash identifies a newer stored payload that this client must preserve.
	// Otherwise, attaching a reference records the activating client's payload. Repeated
	// activation without attachment keeps equivalent input: a randomized codec can produce
	// different bytes for the same input, so hashes and declarations decide whether to write.
	const shouldWritePayload =
		!params.nextDefinitionHashes.includes(existing.definitionHash) &&
		(params.referenceIdToAttach !== undefined ||
			existing.workflowRunInputHash !== payload.workflowRunInputHash ||
			existing.definitionHash !== payload.definitionHash ||
			existing.clientHasherApplied !== payload.clientHasherApplied ||
			existing.clientCodecApplied !== payload.clientCodecApplied ||
			existing.definitionInputCodecApplied !== payload.definitionInputCodecApplied);

	if (!needsReactivation && !shouldWritePayload && params.referenceIdToAttach === undefined) {
		return existing;
	}

	const updates: Partial<SchedulePayload> & { referenceId?: string } = {};
	if (params.referenceIdToAttach !== undefined) {
		updates.referenceId = params.referenceIdToAttach;
	}

	if (shouldWritePayload) {
		updates.workflowRunInput = payload.workflowRunInput;
		updates.workflowRunInputHash = payload.workflowRunInputHash;
		updates.clientHasherApplied = payload.clientHasherApplied;
		updates.clientCodecApplied = payload.clientCodecApplied;
		updates.definitionInputCodecApplied = payload.definitionInputCodecApplied;
		updates.definitionHash = payload.definitionHash;
	}

	if (!needsReactivation) {
		const updatedRow = await txRepos.schedule.update(params.namespaceId, { id: existing.id }, updates);
		if (!updatedRow) {
			throw new NotFoundError(`Schedule not found: ${existing.id}`);
		}
		return updatedRow;
	}

	// A reactivated schedule starts from its next occurrence: what fell while it was inactive is not owed.
	return writeScheduleStateInTx(
		txRepos,
		{
			namespaceId: params.namespaceId,
			id: existing.id,
			state: { status: "active", reason: "reactivated" },
			updates: { ...updates, nextRunAt: params.nextRunAt },
		},
		imminentTimerQueue
	);
}

async function createSchedule(
	txRepos: TxRepositories,
	params: {
		namespaceId: NamespaceId;
		workflowId: string;
		spec: ScheduleSpec;
		payload: SchedulePayload;
		referenceId: string | undefined;
		workflowRunOptions: WorkflowRunOptions | undefined;
		nextRunAt: TimestampMs;
	},
	imminentTimerQueue: ImminentTimerQueue | undefined
): Promise<ScheduleRow | null> {
	const { spec, payload } = params;
	const transitionId = ulid();
	const created = await txRepos.schedule.createIfMissing({
		id: ulid(),
		namespaceId: params.namespaceId,
		workflowId: params.workflowId,
		status: "active",
		type: spec.type,
		cronExpression: spec.type === "cron" ? spec.expression : null,
		cronTimezone: spec.type === "cron" ? (spec.timezone ?? null) : null,
		intervalMs: spec.type === "interval" ? spec.everyMs : null,
		overlapPolicy: spec.overlapPolicy ?? null,
		workflowRunInput: payload.workflowRunInput,
		workflowRunInputHash: payload.workflowRunInputHash,
		clientHasherApplied: payload.clientHasherApplied,
		clientCodecApplied: payload.clientCodecApplied,
		definitionInputCodecApplied: payload.definitionInputCodecApplied,
		definitionHash: payload.definitionHash,
		referenceId: params.referenceId,
		workflowRunOptions: params.workflowRunOptions,
		nextRunAt: params.nextRunAt,
		latestStateTransitionId: transitionId,
	});
	if (!created) {
		return null;
	}
	await txRepos.stateTransition.append({
		id: transitionId,
		type: "schedule",
		scheduleId: created.id,
		revision: created.revision,
		state: { status: "active", reason: "activated" },
	});

	if (imminentTimerQueue) {
		txRepos.onCommit(() =>
			imminentTimerQueue.add([
				{
					type: "recurring",
					id: created.id,
					dueAt: created.nextRunAt,
					priority: params.workflowRunOptions?.priority,
				},
			])
		);
	}

	return created;
}

async function getScheduleByReferenceOrDefinitionForUpdate(
	txRepos: TxRepositories,
	params: { namespaceId: NamespaceId; referenceId: string | undefined; candidateDefinitionHashes: CandidateHashes }
): Promise<ScheduleRow | null> {
	const { namespaceId, referenceId, candidateDefinitionHashes } = params;
	const scheduleByReference = referenceId
		? await txRepos.schedule.get(namespaceId, { referenceId }, { lock: "update" })
		: null;

	// The schedule found by reference id is already locked. Locking another one here could
	// deadlock: two activations each hold one schedule and wait for the other's.
	const schedulesByDefinition = await txRepos.schedule.listByDefinitionHashes(
		namespaceId,
		candidateDefinitionHashes.all,
		scheduleByReference ? undefined : { lock: "update" }
	);

	// Two schedules can be stored under one request's hashes: an older one under a deprecated hash,
	// and one created under the current hash by an activation that did not declare the deprecated one.
	if (schedulesByDefinition.length > 1) {
		throw new ScheduleConflictError({ definitionHash: candidateDefinitionHashes.current, referenceId });
	}

	return scheduleByReference ?? schedulesByDefinition[0] ?? null;
}

async function scheduleRowToDomainInTx(
	txRepos: TxRepositories,
	namespaceId: NamespaceId,
	schedule: ScheduleRow
): Promise<Schedule> {
	const workflowRow = await txRepos.workflow.getById(namespaceId, schedule.workflowId);
	if (!workflowRow) {
		throw new NotFoundError(`Workflow not found: ${schedule.workflowId}`);
	}
	return scheduleRowToDomain(schedule, {
		workflowSource: workflowRow.source,
		workflowName: workflowRow.name,
		workflowVersionId: workflowRow.versionId,
	});
}

export function scheduleRowToDomain(
	schedule: ScheduleRow,
	workflow: { workflowSource: WorkflowSource; workflowName: string; workflowVersionId: string }
): Schedule {
	const spec = toScheduleSpec(schedule);

	return {
		id: schedule.id,
		workflowSource: workflow.workflowSource,
		workflowName: workflow.workflowName,
		workflowVersionId: workflow.workflowVersionId,
		status: schedule.status,
		spec,
		workflowRunInput: schedule.workflowRunInput ?? undefined,
		clientHasherApplied: schedule.clientHasherApplied,
		clientCodecApplied: schedule.clientCodecApplied,
		definitionInputCodecApplied: schedule.definitionInputCodecApplied,
		referenceId: schedule.referenceId ?? undefined,
		workflowRunOptions: schedule.workflowRunOptions ?? undefined,
		createdAt: schedule.createdAt,
		updatedAt: schedule.updatedAt,
		lastOccurrence: schedule.lastOccurrence ?? undefined,
		nextRunAt: schedule.nextRunAt,
	};
}

function toScheduleSpec(schedule: ScheduleRow): ScheduleSpec {
	const overlapPolicy = schedule.overlapPolicy ?? undefined;

	if (schedule.type === "cron") {
		if (schedule.cronExpression === null) {
			throw new Error(`Cron schedule has no expression: ${schedule.id}`);
		}
		return {
			type: "cron",
			expression: schedule.cronExpression,
			timezone: schedule.cronTimezone ?? undefined,
			overlapPolicy,
		};
	}

	schedule.type satisfies "interval";

	if (schedule.intervalMs === null) {
		throw new Error(`Interval schedule has no interval: ${schedule.id}`);
	}
	return { type: "interval", everyMs: schedule.intervalMs, overlapPolicy };
}

function assertIsValidCronSpec(spec: CronScheduleSpec): void {
	const now = Date.now();

	try {
		getNextOccurrence({ type: "cron", expression: spec.expression }, now);
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		throw new ValidationError(`Invalid cron expression "${spec.expression}": ${reason}`);
	}

	if (spec.timezone !== undefined) {
		try {
			getNextOccurrence(spec, now);
		} catch {
			throw new ValidationError(`Invalid cron timezone "${spec.timezone}"`);
		}
	}
}
