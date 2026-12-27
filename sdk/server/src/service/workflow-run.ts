import { isNonEmptyArray, type NonEmptyArray } from "@aikirun/lib/collection/array";
import { toMilliseconds } from "@aikirun/lib/duration";
import { NotFoundError, ValidationError } from "@aikirun/lib/error";
import { getCompositeId } from "@aikirun/lib/id";
import { propsRequiredNonNull } from "@aikirun/lib/object";
import { getRetryDelayUpperBoundMs } from "@aikirun/lib/retry";
import { MAX_TIMESTAMP_MS, type TimestampMs } from "@aikirun/lib/timestamp";
import type {
	WorkflowRunCancelByIdsRequestV1,
	WorkflowRunCreateRequestV1,
	WorkflowRunListChildRunsRequestV1,
	WorkflowRunListRequestV1,
	WorkflowRunListResponseV1,
	WorkflowRunListTransitionsRequestV1,
	WorkflowRunReference,
} from "@aikirun/types/api/workflow-run";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { OpaquePayload } from "@aikirun/types/payload";
import type { WorkflowName, WorkflowVersionId } from "@aikirun/types/workflow";
import type {
	ChildWorkflowRunInfo,
	ChildWorkflowRunWaitTimeout,
	EventInfo,
	EventReference,
	EventWaitTimeout,
	Sleep,
	TerminalChildWorkflowRunSignal,
	TerminalWorkflowRunState,
	WorkflowRunId,
	WorkflowRunRecord,
	WorkflowRunState,
	WorkflowRunStateCancelled,
	WorkflowRunStateScheduledByNew,
} from "@aikirun/types/workflow/run";
import { isTerminalWorkflowRunStatus } from "@aikirun/types/workflow/run";
import type {
	TaskInfo,
	TaskStartOptions,
	TaskState,
	TaskStateDiscarded,
	TaskStatus,
} from "@aikirun/types/workflow/task";
import { ulid } from "ulidx";

import { getOrCreateWorkflowInTx } from "./workflow";
import { setAttributesOnRunInTx, validateAttributes } from "./workflow-run-attribute";
import { WorkflowRunReferenceConflictError, WorkflowRunRevisionConflictError } from "../errors";
import type { Repositories, TxRepositories } from "../infra/db/types";
import type { EventOrWaitTimeoutRow } from "../infra/db/types/event-or-wait-timeout";
import type { SleepRow } from "../infra/db/types/sleep";
import type { TerminalChildRunSignalOrWaitTimeoutWithState } from "../infra/db/types/terminal-child-run-signal-or-wait-timeout";
import type {
	ChildRunWithWorkflow,
	WorkflowRunRowInsert,
	WorkflowRunWithWorkflowAndState,
} from "../infra/db/types/workflow-run";
import type { WorkflowRunStateTransitionRowInsert } from "../infra/db/types/workflow-run-or-task-state-transition";
import type { ImminentTimerQueue } from "../infra/timer/imminent-timer-queue";
import { candidateHashes } from "../lib/hash";
import type { NamespaceRequestContext } from "../middleware/context";
import { type CancelledRunMeta, cancelChildRuns } from "../service/cancel-child-runs";
import { deliverTerminalChildRunSignals, type TerminalChildRun } from "../service/deliver-terminal-child-run-signals";
import { discardStaleTasks } from "../service/discard-stale-tasks";

export interface WorkflowRunServiceDeps {
	repos: Repositories;
	imminentTimerQueue?: ImminentTimerQueue;
}

export const createWorkflowRunService = ({ repos, imminentTimerQueue }: WorkflowRunServiceDeps) => ({
	async createWorkflowRun(
		context: NamespaceRequestContext,
		request: WorkflowRunCreateRequestV1
	): Promise<WorkflowRunId> {
		return repos.transaction(async (txRepos) => createWorkflowRunInTx(context, request, txRepos, imminentTimerQueue));
	},

	async getWorkflowRunById(
		context: NamespaceRequestContext,
		id: string,
		workflow: { name: string; versionId: string } | undefined
	): Promise<WorkflowRunRecord> {
		const { namespaceId } = context;

		const result = await repos.workflowRun.getByIdWithWorkflowAndState({ namespaceId, id, workflow });
		if (!result) {
			if (workflow) {
				throw new NotFoundError(`Workflow run ${workflow.name}:${workflow.versionId} not found: ${id}`);
			}
			throw new NotFoundError(`Workflow run not found: ${id}`);
		}

		return getWorkflowRun(repos, namespaceId, result);
	},

	async getWorkflowRunByReferenceId(
		context: NamespaceRequestContext,
		filter: WorkflowRunReference
	): Promise<WorkflowRunRecord> {
		const { namespaceId } = context;
		const { name, versionId, referenceId } = filter;

		const result = await repos.workflowRun.getByReferenceWithWorkflowAndState({
			namespaceId,
			name,
			versionId,
			source: "user",
			referenceId,
		});
		if (!result) {
			throw new NotFoundError(`Workflow run ${name}:${versionId} not found for reference: ${referenceId}`);
		}

		return getWorkflowRun(repos, namespaceId, result);
	},

	async getWorkflowRunState(context: NamespaceRequestContext, id: string): Promise<WorkflowRunState> {
		const run = await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id });
		if (!run) {
			throw new NotFoundError(`Workflow run not found: ${id}`);
		}
		return run.state;
	},

	async listWorkflowRuns(
		context: NamespaceRequestContext,
		request: WorkflowRunListRequestV1
	): Promise<WorkflowRunListResponseV1> {
		const { namespaceId } = context;
		const { filters, sort, limit = 50, offset = 0 } = request;
		const attributes = isNonEmptyArray(filters?.attributes)
			? await validateAttributes(context, filters.attributes, repos, { acceptInactive: true })
			: undefined;
		const workflowFilter = filters?.workflow;

		const workflows = workflowFilter
			? "versionId" in workflowFilter
				? await repos.workflow.listByNameAndVersion(namespaceId, {
						name: workflowFilter.name,
						versionId: workflowFilter.versionId,
						source: workflowFilter.source,
					})
				: await repos.workflow.listByNameAndVersion(namespaceId, {
						name: workflowFilter.name,
						source: workflowFilter.source,
					})
			: undefined;
		const workflowIds = workflows?.map((workflow) => workflow.id);

		const { rows, total } = workflowFilter
			? isNonEmptyArray(workflowIds)
				? await repos.workflowRun.listByFilters(
						{
							namespaceId,
							id: filters?.id,
							scheduleId: filters?.scheduleId,
							status: isNonEmptyArray(filters?.status) ? filters.status : undefined,
							workflow: {
								ids: workflowIds,
								referenceId: "referenceId" in workflowFilter ? workflowFilter.referenceId : undefined,
							},
							attributes,
						},
						limit,
						offset,
						{ order: sort?.order ?? "desc" }
					)
				: { rows: [], total: 0 }
			: await repos.workflowRun.listByFilters(
					{
						namespaceId,
						id: filters?.id,
						scheduleId: filters?.scheduleId,
						status: isNonEmptyArray(filters?.status) ? filters.status : undefined,
						attributes,
					},
					limit,
					offset,
					{ order: sort?.order ?? "desc" }
				);

		const runIds = rows.map((row) => row.id);
		const taskCountsByRunId = isNonEmptyArray(runIds)
			? await repos.task.countByWorkflowRunIds(runIds)
			: new Map<string, Record<TaskStatus, number>>();

		return {
			runs: rows.map((row) => ({
				id: row.id,
				name: row.name,
				versionId: row.versionId,
				createdAt: row.createdAt,
				status: row.status,
				referenceId: row.referenceId ?? undefined,
				taskCounts: taskCountsByRunId.get(row.id),
			})),
			total,
		};
	},

	async listWorkflowRunTransitions(context: NamespaceRequestContext, request: WorkflowRunListTransitionsRequestV1) {
		const { id, limit, offset, sort } = request;
		const runExists = await repos.workflowRun.exists(context.namespaceId, id);
		if (!runExists) {
			throw new NotFoundError(`Workflow run not found: ${id}`);
		}

		const { rows, total } = await repos.workflowRunOrTaskStateTransition.listByRunId(id, limit, offset, sort);

		return {
			transitions: rows.map((row) => {
				if (row.type === "task") {
					if (!row.taskId) {
						throw new Error(`State transition ${row.id} is of type 'task' but has no taskId`);
					}
					return {
						id: row.id,
						type: row.type,
						createdAt: row.createdAt,
						attempt: row.attempt,
						taskId: row.taskId,
						taskState: row.state as TaskState,
					};
				}
				return {
					id: row.id,
					type: row.type satisfies "workflow_run",
					createdAt: row.createdAt,
					attempt: row.attempt,
					state: row.state as WorkflowRunState,
				};
			}),
			total,
		};
	},

	async resolveRunIdsByReferences(
		context: NamespaceRequestContext,
		references: WorkflowRunReference[]
	): Promise<WorkflowRunId[]> {
		const { namespaceId } = context;

		const nameAndVersionIdPairsByKey = new Map<string, { name: string; versionId: string; source: "user" }>();
		for (const { name, versionId } of references) {
			const key = `${name}:${versionId}`;
			if (!nameAndVersionIdPairsByKey.has(key)) {
				nameAndVersionIdPairsByKey.set(key, { name, versionId, source: "user" });
			}
		}
		const nameAndVersionIdPairs = [...nameAndVersionIdPairsByKey.values()];
		if (!isNonEmptyArray(nameAndVersionIdPairs)) {
			return [];
		}

		const workflows = await repos.workflow.listByNameAndVersionPairs(namespaceId, nameAndVersionIdPairs);
		const workflowsByKey = new Map(workflows.map((workflow) => [`${workflow.name}:${workflow.versionId}`, workflow]));

		const workflowIdAndReferenceIdPairs = references.map(({ name, versionId, referenceId }) => {
			const workflow = workflowsByKey.get(`${name}:${versionId}`);
			if (!workflow) {
				throw new NotFoundError(`Workflow not found: ${name}:${versionId}`);
			}
			return { namespaceId, workflowId: workflow.id, referenceId };
		});
		if (!isNonEmptyArray(workflowIdAndReferenceIdPairs)) {
			return [];
		}

		const runs = await repos.workflowRun.listByWorkflowAndReferenceIdPairs({ pairs: workflowIdAndReferenceIdPairs });
		const runsByKey = new Map(
			runs.reduce<[string, { id: string }][]>((acc, run) => {
				if (run.referenceId !== null) {
					acc.push([`${run.workflowId}:${run.referenceId}`, run]);
				}
				return acc;
			}, [])
		);

		// Map back to original order, throwing for missing runs
		return references.map(({ name, versionId, referenceId }) => {
			const workflow = workflowsByKey.get(`${name}:${versionId}`);
			if (!workflow) {
				throw new NotFoundError(`Workflow not found: ${name}:${versionId}`);
			}
			const run = runsByKey.get(`${workflow.id}:${referenceId}`);
			if (!run) {
				throw new NotFoundError(`Workflow run not found: ${name}:${versionId}:${referenceId}`);
			}
			return run.id as WorkflowRunId;
		});
	},

	async listChildRuns(context: NamespaceRequestContext, request: WorkflowRunListChildRunsRequestV1) {
		const childRuns = await repos.workflowRun.getChildRuns({
			namespaceId: context.namespaceId,
			id: request.id,
			childRunStatus: isNonEmptyArray(request.childRunStatus) ? request.childRunStatus : undefined,
		});
		return {
			runs: childRuns.map((child) => {
				const pool = child.options?.pool;
				return {
					id: child.id,
					options: pool ? { pool } : undefined,
				};
			}),
		};
	},

	async cancelByIds(context: NamespaceRequestContext, request: WorkflowRunCancelByIdsRequestV1) {
		const ids = request.ids;
		if (!isNonEmptyArray(ids)) {
			return { cancelledIds: [] };
		}

		return repos.transaction(async (txRepos) => cancelByIdsInTx(context, ids, txRepos, imminentTimerQueue));
	},

	async hasTerminated(context: NamespaceRequestContext, runId: string) {
		const run = await repos.workflowRun.getById({ namespaceId: context.namespaceId, id: runId });
		if (!run) {
			throw new NotFoundError(`Workflow run not found: ${runId}`);
		}
		return { terminated: isTerminalWorkflowRunStatus(run.status) };
	},
});

export type WorkflowRunService = ReturnType<typeof createWorkflowRunService>;

async function createWorkflowRunInTx(
	context: NamespaceRequestContext,
	request: WorkflowRunCreateRequestV1,
	txRepos: TxRepositories,
	imminentTimerQueue: ImminentTimerQueue | undefined
): Promise<WorkflowRunId> {
	const { namespaceId, logger } = context;
	const name = request.name as WorkflowName;
	const versionId = request.versionId as WorkflowVersionId;
	const { input, inputHash, options, parent, attributes } = request;
	const referenceId = options?.reference?.id;

	if (parent) {
		const parentRun = await txRepos.workflowRun.getById({ namespaceId, id: parent.workflowRunId }, { lock: "share" });
		if (!parentRun) {
			throw new NotFoundError(`Workflow run not found: ${parent.workflowRunId}`);
		}
		if (parentRun.revision !== parent.expectedRevision) {
			throw new WorkflowRunRevisionConflictError(parent.workflowRunId as WorkflowRunId, parent.expectedRevision);
		}
	}

	const workflow = await getOrCreateWorkflowInTx({ namespaceId, name, versionId, source: "user" }, txRepos);

	const now = Date.now();
	const runId = ulid() as WorkflowRunId;
	const delay = options?.delay;

	const scheduledAt = delay ? now + toMilliseconds(delay) : now;
	if (scheduledAt > MAX_TIMESTAMP_MS) {
		throw new ValidationError("The delay is too long: the run would start after the year 9999");
	}

	const retry = options?.retry;
	if (retry) {
		const firstRetryDelayMs = getRetryDelayUpperBoundMs(1, retry);
		if (firstRetryDelayMs !== undefined && scheduledAt + firstRetryDelayMs > MAX_TIMESTAMP_MS) {
			throw new ValidationError("The retry delay is too long: the first retry would be after the year 9999");
		}
	}

	const transitionId = ulid();

	const workflowRunEntry: WorkflowRunRowInsert = {
		id: runId,
		namespaceId,
		workflowId: workflow.id,
		parentWorkflowRunId: parent?.workflowRunId,
		status: "scheduled",
		clientHasherApplied: request.clientHasherApplied,
		clientCodecApplied: request.clientCodecApplied,
		definitionInputCodecApplied: request.definitionInputCodecApplied ?? false,
		input,
		inputHash: inputHash.value,
		options: options && {
			retry: options.retry,
			pool: options.pool,
			priority: options.priority,
			clientCodecPolicy: options.clientCodecPolicy,
		},
		referenceId,
		latestStateTransitionId: transitionId,
		scheduledAt: scheduledAt as TimestampMs,
	};
	if (propsRequiredNonNull(workflowRunEntry, "referenceId")) {
		const runInserted = await txRepos.workflowRun.insertIfMissing(workflowRunEntry);
		if (!runInserted) {
			// The workflow already has a run with this reference id.
			const existingRun = await getExistingWorkflowRunByReferenceInTx(
				context,
				request,
				{ workflowId: workflow.id, referenceId: workflowRunEntry.referenceId },
				txRepos
			);
			if (!existingRun) {
				throw new Error(`Failed to get or create workflow run ${name}:${versionId} with reference id ${referenceId}`);
			}
			return existingRun.id as WorkflowRunId;
		}
	} else {
		await txRepos.workflowRun.insert(workflowRunEntry);
	}

	if (isNonEmptyArray(attributes)) {
		await setAttributesOnRunInTx(context, { runId, attributes }, txRepos);
	}

	const state: WorkflowRunStateScheduledByNew = {
		status: "scheduled",
		scheduledAt,
		reason: "new",
	};

	await txRepos.workflowRunOrTaskStateTransition.append({
		id: transitionId,
		workflowRunId: runId,
		type: "workflow_run",
		attempt: 1,
		revision: 0,
		state,
	});

	if (imminentTimerQueue) {
		txRepos.onCommit(() =>
			imminentTimerQueue.add([{ type: "scheduled", id: runId, dueAt: scheduledAt, priority: options?.priority }])
		);
	}

	logger.debug("Created workflow run", {
		"aiki.workflowName": name,
		"aiki.versionId": versionId,
		"aiki.runId": runId,
		"aiki.referenceId": referenceId,
		"aiki.options": options,
	});

	return runId;
}

async function getExistingWorkflowRunByReferenceInTx(
	{ namespaceId }: NamespaceRequestContext,
	request: WorkflowRunCreateRequestV1,
	{ workflowId, referenceId }: { workflowId: string; referenceId: string },
	txRepos: TxRepositories
) {
	const existingRun = await txRepos.workflowRun.getByWorkflowAndReferenceId({ namespaceId, workflowId, referenceId });
	if (!existingRun) {
		return null;
	}

	if (!candidateHashes(request.inputHash).all.includes(existingRun.inputHash)) {
		const conflictPolicy = request.options?.reference?.conflictPolicy ?? "error";
		if (conflictPolicy === "error") {
			throw new WorkflowRunReferenceConflictError(
				request.name as WorkflowName,
				request.versionId as WorkflowVersionId,
				referenceId
			);
		}
		conflictPolicy satisfies "return_existing";
	}

	return existingRun;
}

async function cancelByIdsInTx(
	context: NamespaceRequestContext,
	ids: NonEmptyArray<string>,
	txRepos: TxRepositories,
	imminentTimerQueue: ImminentTimerQueue | undefined
) {
	const { namespaceId, logger } = context;
	const cancelledRuns = await txRepos.workflowRun.bulkTransitionToCancelledInNamespace(namespaceId, ids);
	if (!isNonEmptyArray(cancelledRuns)) {
		return { cancelledIds: [] };
	}
	const cancelledRunIds = cancelledRuns.map((run) => run.id) as NonEmptyArray<string>;

	const now = Date.now() as TimestampMs;
	await discardStaleTasks(cancelledRuns, ["running", "awaiting_retry"], txRepos);
	await txRepos.sleep.bulkCancelByWorkflowRunIds(cancelledRunIds, now);
	await txRepos.workflowRunOutbox.deleteByWorkflowRunIds(cancelledRunIds);

	const cancelStateTransitionEntries: WorkflowRunStateTransitionRowInsert[] = [];
	const cancelledRunStateTransitionUpdates: {
		filter: { namespaceId: NamespaceId; id: string };
		update: { stateTransitionId: string };
	}[] = [];
	const cancelledRunsMeta: CancelledRunMeta[] = [];
	const cancelledRunsHavingParent: TerminalChildRun[] = [];

	for (const run of cancelledRuns) {
		const stateTransitionId = ulid();
		cancelStateTransitionEntries.push({
			id: stateTransitionId,
			workflowRunId: run.id,
			type: "workflow_run",
			attempt: run.attempts,
			revision: run.revision,
			state: { status: "cancelled" } satisfies WorkflowRunStateCancelled,
		});
		cancelledRunStateTransitionUpdates.push({ filter: { namespaceId, id: run.id }, update: { stateTransitionId } });
		cancelledRunsMeta.push({
			namespaceId,
			id: run.id,
			pool: run.options?.pool,
			priority: run.options?.priority,
		});
		if (run.parentWorkflowRunId !== null) {
			cancelledRunsHavingParent.push({
				namespaceId,
				id: run.id,
				latestStateTransitionId: stateTransitionId,
				parentWorkflowRunId: run.parentWorkflowRunId,
				status: "cancelled",
			});
		}
	}

	if (isNonEmptyArray(cancelStateTransitionEntries) && isNonEmptyArray(cancelledRunStateTransitionUpdates)) {
		await txRepos.workflowRunOrTaskStateTransition.appendBatch(cancelStateTransitionEntries);
		await txRepos.workflowRun.bulkSetLatestStateTransitionId(cancelledRunStateTransitionUpdates);
	}

	if (isNonEmptyArray(cancelledRunsHavingParent)) {
		const parentWakeTimers = await deliverTerminalChildRunSignals(cancelledRunsHavingParent, now, txRepos, logger);
		if (imminentTimerQueue && isNonEmptyArray(parentWakeTimers)) {
			txRepos.onCommit(() => imminentTimerQueue.add(parentWakeTimers));
		}
	}

	if (isNonEmptyArray(cancelledRunsMeta)) {
		const childCancellationTimers = await cancelChildRuns(cancelledRunsMeta, txRepos, logger);
		if (imminentTimerQueue && isNonEmptyArray(childCancellationTimers)) {
			txRepos.onCommit(() => imminentTimerQueue.add(childCancellationTimers));
		}
	}

	return { cancelledIds: cancelledRunIds };
}

async function getWorkflowRun(
	repos: Repositories,
	namespaceId: NamespaceId,
	{ run, workflow, state }: WorkflowRunWithWorkflowAndState
): Promise<WorkflowRunRecord> {
	// The run row (carrying signalSequence) is must be read before these rows.
	// A signal landing between the two reads then shows up in the read event_or_wait_timeout/terminal_child_run_signal_or_wait_timeout
	// rows but not in the read signalSequence (it will be stale).
	// A suspend request using the stale signalSequence simply reschedules — safe.
	// In the reverse order i.e. these rows being read before the run row, the signalSequence
	// will be current but there will be no corresponding event_or_wait_timeout/terminal_child_run_signal_or_wait_timeout rows is
	// catastrophic because the wait would find no rows to replay against, then attempt to suspend, which succeeds
	// because the expectedSignalSequence matches, therefore, sleeping through a signal that is already recorded.
	const [taskRows, sleepRows, eventOrWaitTimeoutRows, childRunRows, terminalChildRunSignalOrWaitTimeoutRows] =
		await Promise.all([
			repos.task.listByWorkflowRunIdWithState(run.id),
			repos.sleep.listByWorkflowRunId(run.id as WorkflowRunId),
			repos.eventOrWaitTimeout.listByWorkflowRunId(run.id),
			repos.workflowRun.getChildRunsWithWorkflow({ namespaceId, id: run.id }),
			repos.terminalChildRunSignalOrWaitTimeout.listByParentRunIdWithChildState(run.id),
		]);

	const eventsOrWaitTimeouts = buildEventsOrWaitTimeoutsByName(eventOrWaitTimeoutRows);
	const terminalChildWorkflowRunSignals = buildTerminalChildWorkflowRunSignalsByRunId(
		terminalChildRunSignalOrWaitTimeoutRows
	);
	const childWorkflowRunWaitTimeouts = buildChildWorkflowRunWaitTimeoutsByRunId(
		terminalChildRunSignalOrWaitTimeoutRows
	);

	return {
		id: run.id,
		name: workflow.name,
		versionId: workflow.versionId,
		source: workflow.source,
		createdAt: run.createdAt,
		revision: run.revision,
		signalSequence: run.signalSequence,
		stateTransitionId: run.latestStateTransitionId,
		input: run.input ?? undefined,
		inputHash: run.inputHash,
		clientHasherApplied: run.clientHasherApplied,
		clientCodecApplied: run.clientCodecApplied,
		definitionInputCodecApplied: run.definitionInputCodecApplied,
		referenceId: run.referenceId ?? undefined,
		options: run.options !== null ? run.options : undefined,
		attempts: run.attempts,
		state,
		tasks: buildTasksByAddress(taskRows),
		sleeps: buildSleepsByDuration(sleepRows),
		eventsOrWaitTimeouts,
		childWorkflowRuns: buildChildWorkflowRunsByAddress(childRunRows),
		terminalChildWorkflowRunSignals,
		childWorkflowRunWaitTimeouts,
		parentWorkflowRunId: run.parentWorkflowRunId ?? undefined,
		scheduleId: run.scheduleId ?? undefined,
		...buildOldWorkerRecordFields(eventsOrWaitTimeouts, terminalChildWorkflowRunSignals, childWorkflowRunWaitTimeouts),
	};
}

function buildTasksByAddress(
	tasks: Array<{
		id: string;
		name: string;
		inputHash: string;
		options: TaskStartOptions | null;
		attempts: number;
		state: TaskState;
	}>
): Record<string, TaskInfo[]> {
	const tasksByAddress: Record<string, TaskInfo[]> = {};
	for (const task of tasks) {
		const address = getCompositeId({ name: task.name, referenceId: task.inputHash });
		const taskInfo: TaskInfo = {
			id: task.id,
			name: task.name,
			state: task.state as Exclude<TaskState, TaskStateDiscarded>,
			inputHash: task.inputHash,
			options: task.options ?? undefined,
			attempts: task.attempts,
		};
		const tasksForAddress = tasksByAddress[address];
		if (tasksForAddress) {
			tasksForAddress.push(taskInfo);
		} else {
			tasksByAddress[address] = [taskInfo];
		}
	}
	return tasksByAddress;
}

function buildSleepsByDuration(sleepRows: SleepRow[]): Record<string, Sleep[]> {
	const sleepsByDuration: Record<string, Sleep[]> = {};

	for (const row of sleepRows) {
		const { id, durationMs } = row;
		let sleeps = sleepsByDuration[durationMs];
		if (!sleeps) {
			sleeps = [];
			sleepsByDuration[durationMs] = sleeps;
		}

		switch (row.status) {
			case "sleeping":
				sleeps.push({ id, durationMs, status: row.status, wakeupAt: row.wakeupAt });
				break;
			case "completed": {
				const { completedAt } = row;
				if (completedAt === null) {
					throw Error(`Sleep ${id} completed but no completedAt timestamp`);
				}
				sleeps.push({ id, durationMs, status: row.status, completedAt });
				break;
			}
			case "cancelled": {
				const { cancelledAt } = row;
				if (cancelledAt === null) {
					throw Error(`Sleep ${id} cancelled but no cancelledAt timestamp`);
				}
				sleeps.push({ id, durationMs, status: row.status, cancelledAt });
				break;
			}
			default:
				row.status satisfies never;
		}
	}

	return sleepsByDuration;
}

function buildEventsOrWaitTimeoutsByName(
	eventOrWaitTimeoutRows: EventOrWaitTimeoutRow[]
): Record<string, (EventInfo | EventWaitTimeout)[]> {
	const eventsOrWaitTimeoutsByName: Record<string, (EventInfo | EventWaitTimeout)[]> = {};

	for (const row of eventOrWaitTimeoutRows) {
		let eventsOrWaitTimeouts = eventsOrWaitTimeoutsByName[row.name];
		if (!eventsOrWaitTimeouts) {
			eventsOrWaitTimeouts = [];
			eventsOrWaitTimeoutsByName[row.name] = eventsOrWaitTimeouts;
		}

		switch (row.type) {
			case "event":
				eventsOrWaitTimeouts.push({
					type: row.type,
					data: row.data ?? undefined,
					clientCodecApplied: row.clientCodecApplied,
					sentAt: row.createdAt,
					reference: row.referenceId ? { id: row.referenceId } : undefined,
				});
				break;
			case "timeout": {
				const { timedOutAt } = row;
				if (timedOutAt === null) {
					throw Error(`Event wait ${row.id} timed out but no timeoutAt timestamp`);
				}
				eventsOrWaitTimeouts.push({
					type: row.type,
					timedOutAt: timedOutAt,
				});
				break;
			}
			default:
				row.type satisfies never;
		}
	}

	return eventsOrWaitTimeoutsByName;
}

function buildTerminalChildWorkflowRunSignalsByRunId(
	terminalChildRunSignalOrWaitTimeoutRows: TerminalChildRunSignalOrWaitTimeoutWithState[]
): Record<string, TerminalChildWorkflowRunSignal> {
	const signalsByChildRunId: Record<string, TerminalChildWorkflowRunSignal> = {};

	for (const row of terminalChildRunSignalOrWaitTimeoutRows) {
		switch (row.type) {
			case "terminal_child_run_signal": {
				const { childWorkflowRunState } = row;
				if (childWorkflowRunState === null) {
					throw new Error(`Terminal child run signal ${row.id} has no child run state`);
				}

				signalsByChildRunId[row.childWorkflowRunId] = { state: childWorkflowRunState as TerminalWorkflowRunState };
				break;
			}
			case "timeout":
				break;
			default:
				row.type satisfies never;
		}
	}

	return signalsByChildRunId;
}

function buildChildWorkflowRunWaitTimeoutsByRunId(
	terminalChildRunSignalOrWaitTimeoutRows: TerminalChildRunSignalOrWaitTimeoutWithState[]
): Record<string, ChildWorkflowRunWaitTimeout[]> {
	const timeoutsByChildRunId: Record<string, ChildWorkflowRunWaitTimeout[]> = {};

	for (const row of terminalChildRunSignalOrWaitTimeoutRows) {
		switch (row.type) {
			case "terminal_child_run_signal":
				break;
			case "timeout": {
				const { timedOutAt } = row;
				if (timedOutAt === null) {
					throw new Error(`Child workflow run wait ${row.id} timed out but no timedOutAt timestamp`);
				}

				let timeouts = timeoutsByChildRunId[row.childWorkflowRunId];
				if (!timeouts) {
					timeouts = [];
					timeoutsByChildRunId[row.childWorkflowRunId] = timeouts;
				}
				timeouts.push({ timedOutAt });
				break;
			}
			default:
				row.type satisfies never;
		}
	}

	return timeoutsByChildRunId;
}

type OldWorkerEventWait =
	| {
			status: "received";
			data?: OpaquePayload;
			clientCodecApplied: boolean;
			sentAt: number;
			reference?: EventReference;
	  }
	| { status: "timeout"; timedOutAt: number };

interface OldWorkerChildWorkflowRunWaits {
	timeouts: ChildWorkflowRunWaitTimeout[];
	terminal?: TerminalChildWorkflowRunSignal;
}

/**
 * Workers before 0.49.0 read a run's events, event wait timeouts and child run outcomes from
 * `eventWaits` and `childWorkflowRunWaits`. Without them, such a worker throws inside the workflow
 * and the run fails, so the server keeps sending them until the release after 0.49.0.
 */
function buildOldWorkerRecordFields(
	eventsOrWaitTimeouts: Record<string, (EventInfo | EventWaitTimeout)[]>,
	terminalChildWorkflowRunSignals: Record<string, TerminalChildWorkflowRunSignal>,
	childWorkflowRunWaitTimeouts: Record<string, ChildWorkflowRunWaitTimeout[]>
): {
	eventWaits: Record<string, OldWorkerEventWait[]>;
	childWorkflowRunWaits: Record<string, OldWorkerChildWorkflowRunWaits>;
} {
	const eventWaits: Record<string, OldWorkerEventWait[]> = {};
	for (const [name, entries] of Object.entries(eventsOrWaitTimeouts)) {
		eventWaits[name] = entries.map((entry): OldWorkerEventWait => {
			switch (entry.type) {
				case "event":
					return {
						status: "received",
						data: entry.data,
						clientCodecApplied: entry.clientCodecApplied,
						sentAt: entry.sentAt,
						reference: entry.reference,
					};
				case "timeout":
					return { status: "timeout", timedOutAt: entry.timedOutAt };
				default:
					return entry satisfies never;
			}
		});
	}

	const childWorkflowRunWaits: Record<string, OldWorkerChildWorkflowRunWaits> = {};
	for (const [childRunId, timeouts] of Object.entries(childWorkflowRunWaitTimeouts)) {
		childWorkflowRunWaits[childRunId] = { timeouts };
	}
	for (const [childRunId, signal] of Object.entries(terminalChildWorkflowRunSignals)) {
		const waits = childWorkflowRunWaits[childRunId];
		if (waits) {
			waits.terminal = signal;
		} else {
			childWorkflowRunWaits[childRunId] = { timeouts: [], terminal: signal };
		}
	}

	return { eventWaits, childWorkflowRunWaits };
}

function buildChildWorkflowRunsByAddress(childRuns: ChildRunWithWorkflow[]): Record<string, ChildWorkflowRunInfo[]> {
	const childRunsByAddress: Record<string, ChildWorkflowRunInfo[]> = {};

	for (const { run: childRun, workflow: childWorkflow } of childRuns) {
		const childRunAddress = getCompositeId({
			name: childWorkflow.name,
			versionId: childWorkflow.versionId,
			referenceId: childRun.referenceId ?? childRun.inputHash,
		});

		const childRunInfo: ChildWorkflowRunInfo = {
			id: childRun.id,
			name: childWorkflow.name,
			versionId: childWorkflow.versionId,
			inputHash: childRun.inputHash,
		};

		const addressChildRuns = childRunsByAddress[childRunAddress];
		if (addressChildRuns) {
			addressChildRuns.push(childRunInfo);
		} else {
			childRunsByAddress[childRunAddress] = [childRunInfo];
		}
	}

	return childRunsByAddress;
}
