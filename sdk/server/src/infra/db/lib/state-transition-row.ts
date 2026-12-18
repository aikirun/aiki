import type { ScheduleState } from "@aikirun/types/schedule";
import type { WorkflowRunState } from "@aikirun/types/workflow/run";
import type { TaskState } from "@aikirun/types/workflow/task";
import { decodeTime } from "ulidx";

import type {
	ScheduleStateTransitionRow,
	StateTransitionRow,
	StateTransitionRowSelect,
	TaskStateTransitionRow,
	WorkflowRunStateTransitionRow,
} from "../types/state-transition";

/**
 * JSON cannot represent `undefined` — keys with `undefined` values are dropped on insert.
 * These functions restore missing keys when reading JSON data back from the database,
 * ensuring the returned objects conform to their domain types.
 */

export function toWorkflowRunState(params: { stateTransitionId: string; state: unknown }): WorkflowRunState {
	const { stateTransitionId } = params;
	const state = params.state as Record<string, unknown>;
	if (state.status === "completed") {
		if (!("output" in state)) {
			state.output = undefined;
		}
		// Pre-flag completed states omit the declaration; treat as not applied.
		if (!("definitionOutputCodecApplied" in state)) {
			state.definitionOutputCodecApplied = false;
		}
	}
	if (state.status === "sleeping") {
		// States saved before 2026-08-01 name the wake time awakeAt.
		if ("awakeAt" in state) {
			state.wakeupAt = state.awakeAt;
		}
		if (!("durationMs" in state)) {
			state.durationMs = estimateSleepDurationMs(stateTransitionId, state.wakeupAt);
		}
	}
	return state as unknown as WorkflowRunState;
}

/**
 * For a sleeping state saved without its duration. The server mints the transition's id right after reading
 * the clock it adds the duration to, so the wake time minus the id's time is the duration. It comes out short
 * by however far the clock moved between the two reads, and no sleep is shorter than 1 ms.
 */
function estimateSleepDurationMs(stateTransitionId: string, wakeupAt: unknown): number {
	if (typeof wakeupAt !== "number") {
		throw new Error(`Sleeping state of transition ${stateTransitionId} has no wake time`);
	}
	return Math.max(1, wakeupAt - decodeTime(stateTransitionId));
}

export function toTaskState(raw: unknown): TaskState {
	const state = raw as Record<string, unknown>;
	if (state.status === "completed") {
		if (!("output" in state)) {
			state.output = undefined;
		}
		// Pre-flag completed states omit the declaration; treat as not applied.
		if (!("definitionOutputCodecApplied" in state)) {
			state.definitionOutputCodecApplied = false;
		}
	}
	return state as unknown as TaskState;
}

export function toStateTransitionRow(row: StateTransitionRowSelect): StateTransitionRow {
	const { id, status, revision, createdAt } = row;
	switch (row.type) {
		case "workflow_run": {
			if (
				row.workflowRunId === null ||
				row.attempt === null ||
				row.taskId !== null ||
				row.taskSequence !== null ||
				row.scheduleId !== null
			) {
				throw new Error(`State transition ${id} has columns that do not match type 'workflow_run'`);
			}
			return {
				id,
				status,
				revision,
				createdAt,
				type: "workflow_run",
				workflowRunId: row.workflowRunId,
				attempt: row.attempt,
				taskId: null,
				taskSequence: null,
				scheduleId: null,
				state: toWorkflowRunState({ stateTransitionId: id, state: row.state }),
			};
		}
		case "task": {
			if (
				row.workflowRunId === null ||
				row.attempt === null ||
				row.taskId === null ||
				row.taskSequence === null ||
				row.scheduleId !== null
			) {
				throw new Error(`State transition ${id} has columns that do not match type 'task'`);
			}
			return {
				id,
				status,
				revision,
				createdAt,
				type: "task",
				workflowRunId: row.workflowRunId,
				attempt: row.attempt,
				taskId: row.taskId,
				taskSequence: row.taskSequence,
				scheduleId: null,
				state: toTaskState(row.state),
			};
		}
		case "schedule": {
			if (
				row.scheduleId === null ||
				row.workflowRunId !== null ||
				row.attempt !== null ||
				row.taskId !== null ||
				row.taskSequence !== null
			) {
				throw new Error(`State transition ${id} has columns that do not match type 'schedule'`);
			}
			return {
				id,
				status,
				revision,
				createdAt,
				type: "schedule",
				workflowRunId: null,
				attempt: null,
				taskId: null,
				taskSequence: null,
				scheduleId: row.scheduleId,
				state: row.state as ScheduleState,
			};
		}
		default: {
			return row.type satisfies never;
		}
	}
}

export function toRunOwnedStateTransitionRow(
	row: StateTransitionRowSelect
): WorkflowRunStateTransitionRow | TaskStateTransitionRow {
	const narrowed = toStateTransitionRow(row);
	if (narrowed.type !== "workflow_run" && narrowed.type !== "task") {
		throw new Error(`State transition ${row.id} doesn't belong to a run`);
	}
	return narrowed;
}

export function toScheduleStateTransitionRow(row: StateTransitionRowSelect): ScheduleStateTransitionRow {
	const narrowed = toStateTransitionRow(row);
	if (narrowed.type !== "schedule") {
		throw new Error(`State transition ${row.id} doesn't belong to a schedule`);
	}
	return narrowed;
}
