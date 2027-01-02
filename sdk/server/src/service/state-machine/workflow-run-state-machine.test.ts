import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import { ValidationError } from "@aikirun/lib/error";
import { MAX_TIMESTAMP_MS, type TimestampMs } from "@aikirun/lib/timestamp";
import { workflowRunStateByStatus } from "@aikirun/testing/data-factory/workflow/run";
import { asOpaquePayload } from "@aikirun/testing/payload";
import type { WorkflowRunStateRequest } from "@aikirun/types/api/workflow-run";
import {
	type TimedWorkflowRunStatus,
	WORKFLOW_RUN_QUEUED_REASON,
	WORKFLOW_RUN_SCHEDULED_REASONS,
	WORKFLOW_RUN_STALLED_REASONS,
	WORKFLOW_RUN_STATUSES,
	type WorkflowRunId,
	type WorkflowRunState,
	type WorkflowRunStatus,
} from "@aikirun/types/workflow/run";
import { describe, expect, test } from "vitest";

import { assertIsValidWorkflowRunStateTransition, convertDurationToTimestamp } from "./workflow-run-state-machine";
import { InvalidWorkflowRunStateTransitionError } from "../../errors";

describe("assertIsValidWorkflowRunStateTransition", () => {
	function attemptTransition(fromStatus: WorkflowRunStatus, to: { status: WorkflowRunStatus; reason?: string }): void {
		assertIsValidWorkflowRunStateTransition(
			"run-1" as WorkflowRunId,
			workflowRunStateByStatus[fromStatus],
			to as WorkflowRunStateRequest
		);
	}

	const validTransitions: Record<
		WorkflowRunStatus,
		Partial<Record<WorkflowRunStatus, { reasons?: NonEmptyArray<string> }>>
	> = {
		scheduled: { paused: {}, cancelled: {} },
		queued: { running: {}, paused: {}, cancelled: {}, failed: {}, stalled: { reasons: ["aged_out"] } },
		running: {
			running: {},
			paused: {},
			sleeping: {},
			awaiting_event: {},
			awaiting_retry: {},
			awaiting_task_retry: {},
			awaiting_child_workflow: {},
			awaiting_fix: {},
			cancelled: {},
			completed: {},
			failed: {},
		},
		paused: { scheduled: { reasons: ["resumption"] }, cancelled: {} },
		sleeping: { scheduled: { reasons: ["wakeup_early"] }, cancelled: {} },
		awaiting_event: { scheduled: { reasons: ["event"] }, cancelled: {} },
		awaiting_retry: { cancelled: {} },
		awaiting_task_retry: { cancelled: {} },
		awaiting_child_workflow: { scheduled: { reasons: ["child_workflow"] }, cancelled: {} },
		awaiting_fix: { cancelled: {} },
		stalled: { scheduled: { reasons: ["redelivery"] }, cancelled: {} },
		cancelled: {},
		completed: {},
		failed: {},
	};

	const reasonsByDestination = {
		scheduled: WORKFLOW_RUN_SCHEDULED_REASONS,
		queued: WORKFLOW_RUN_QUEUED_REASON,
		stalled: WORKFLOW_RUN_STALLED_REASONS,
	} satisfies Record<Extract<WorkflowRunState, { reason: string }>["status"], readonly string[]>;

	const possibleReasons = Array.from(new Set(Object.values(reasonsByDestination).flat()));

	for (const fromStatus of WORKFLOW_RUN_STATUSES) {
		describe(`from ${fromStatus}`, () => {
			const validDestinations = validTransitions[fromStatus];

			for (const toStatus of WORKFLOW_RUN_STATUSES) {
				const validDestination = validDestinations[toStatus];

				if (validDestination === undefined) {
					test(`declines to ${toStatus}`, () => {
						expect(() => attemptTransition(fromStatus, { status: toStatus })).toThrow(
							InvalidWorkflowRunStateTransitionError
						);
					});
					if (toStatus in reasonsByDestination) {
						for (const reason of possibleReasons) {
							test(`declines to ${toStatus} (${reason})`, () => {
								expect(() => attemptTransition(fromStatus, { status: toStatus, reason })).toThrow(
									InvalidWorkflowRunStateTransitionError
								);
							});
						}
					}
					continue;
				}

				const validReasons = validDestination?.reasons;
				if (validReasons === undefined) {
					test(`accepts to ${toStatus}`, () => {
						expect(() => attemptTransition(fromStatus, { status: toStatus })).not.toThrow();
					});
					continue;
				}

				for (const reason of validReasons) {
					test(`accepts to ${toStatus} (${reason})`, () => {
						expect(() => attemptTransition(fromStatus, { status: toStatus, reason })).not.toThrow();
					});
				}
				for (const reason of possibleReasons) {
					if (validReasons.includes(reason)) {
						continue;
					}
					test(`declines to ${toStatus} (${reason})`, () => {
						expect(() => attemptTransition(fromStatus, { status: toStatus, reason })).toThrow(
							InvalidWorkflowRunStateTransitionError
						);
						expect(() => attemptTransition(fromStatus, { status: toStatus, reason })).toThrow(
							`${reason} reason not allowed`
						);
					});
				}
			}
		});
	}
});

describe("convertDurationToTimestamp", () => {
	const now = 1_000 as TimestampMs;

	test("scheduled: scheduledInMs becomes an absolute scheduledAt", () => {
		expect(convertDurationToTimestamp({ status: "scheduled", reason: "event", scheduledInMs: 500 }, now)).toEqual({
			status: "scheduled",
			reason: "event",
			scheduledAt: 1_500,
		});
	});

	test("sleeping: durationMs is kept and becomes an absolute wakeupAt", () => {
		expect(convertDurationToTimestamp({ status: "sleeping", durationMs: 500 }, now)).toEqual({
			status: "sleeping",
			durationMs: 500,
			wakeupAt: 1_500,
		});
	});

	test("awaiting_event with a timeout: timeoutInMs becomes an absolute timeoutAt", () => {
		expect(
			convertDurationToTimestamp({ status: "awaiting_event", eventName: "order-shipped", timeoutInMs: 500 }, now)
		).toEqual({ status: "awaiting_event", eventName: "order-shipped", timeoutAt: 1_500 });
	});

	test("awaiting_event without a timeout: passes through with no timeoutAt", () => {
		expect(convertDurationToTimestamp({ status: "awaiting_event", eventName: "order-shipped" }, now)).toEqual({
			status: "awaiting_event",
			eventName: "order-shipped",
		});
	});

	test("awaiting_retry caused by a task: nextAttemptInMs becomes nextAttemptAt", () => {
		expect(
			convertDurationToTimestamp(
				{ status: "awaiting_retry", cause: "task", taskId: "task-1", nextAttemptInMs: 500 },
				now
			)
		).toEqual({ status: "awaiting_retry", cause: "task", taskId: "task-1", nextAttemptAt: 1_500 });
	});

	test("awaiting_retry caused by a child workflow: nextAttemptInMs becomes nextAttemptAt", () => {
		expect(
			convertDurationToTimestamp(
				{ status: "awaiting_retry", cause: "child_workflow", childWorkflowRunId: "child-1", nextAttemptInMs: 500 },
				now
			)
		).toEqual({
			status: "awaiting_retry",
			cause: "child_workflow",
			childWorkflowRunId: "child-1",
			nextAttemptAt: 1_500,
		});
	});

	test("awaiting_retry caused by self: nextAttemptInMs becomes nextAttemptAt", () => {
		const error = { name: "Error", message: "boom" };
		expect(
			convertDurationToTimestamp({ status: "awaiting_retry", cause: "self", error, nextAttemptInMs: 500 }, now)
		).toEqual({ status: "awaiting_retry", cause: "self", error, nextAttemptAt: 1_500 });
	});

	test("awaiting_child_workflow with a timeout: timeoutInMs becomes an absolute timeoutAt", () => {
		expect(
			convertDurationToTimestamp(
				{
					status: "awaiting_child_workflow",
					childWorkflowRunId: "child-1",
					timeoutInMs: 500,
				},
				now
			)
		).toEqual({
			status: "awaiting_child_workflow",
			childWorkflowRunId: "child-1",
			timeoutAt: 1_500,
		});
	});

	test("awaiting_child_workflow without a timeout: passes through with no timeoutAt", () => {
		expect(
			convertDurationToTimestamp({ status: "awaiting_child_workflow", childWorkflowRunId: "child-1" }, now)
		).toEqual({
			status: "awaiting_child_workflow",
			childWorkflowRunId: "child-1",
		});
	});

	test("completed with an output: keeps the output", () => {
		expect(
			convertDurationToTimestamp(
				{ status: "completed", output: asOpaquePayload({ orderId: "order-7" }), definitionOutputCodecApplied: false },
				now
			)
		).toEqual({
			status: "completed",
			output: asOpaquePayload({ orderId: "order-7" }),
			definitionOutputCodecApplied: false,
		});
	});

	test("completed without an output: normalizes output to undefined", () => {
		expect(convertDurationToTimestamp({ status: "completed", definitionOutputCodecApplied: false }, now)).toEqual({
			status: "completed",
			output: undefined,
			definitionOutputCodecApplied: false,
		});
	});

	Object.entries({
		running: { status: "running" },
		paused: { status: "paused" },
		stalled: { status: "stalled", reason: "aged_out" },
		cancelled: { status: "cancelled" },
		failed: { status: "failed", cause: "self", error: { name: "Error", message: "boom" } },
	} satisfies {
		[Status in Exclude<WorkflowRunStateRequest["status"], TimedWorkflowRunStatus | "completed">]: Extract<
			WorkflowRunStateRequest,
			{ status: Status }
		>;
	}).forEach(([status, request]) => {
		test(`${status}: carries no duration and passes through unchanged`, () => {
			expect(convertDurationToTimestamp(request, now)).toEqual(request);
		});
	});

	Object.entries({
		scheduled: (durationMs) => ({ status: "scheduled", reason: "event", scheduledInMs: durationMs }),
		sleeping: (durationMs) => ({ status: "sleeping", durationMs }),
		awaiting_retry: (durationMs) => ({
			status: "awaiting_retry",
			cause: "task",
			taskId: "task-1",
			nextAttemptInMs: durationMs,
		}),
		awaiting_event: (durationMs) => ({ status: "awaiting_event", eventName: "order-shipped", timeoutInMs: durationMs }),
		awaiting_child_workflow: (durationMs) => ({
			status: "awaiting_child_workflow",
			childWorkflowRunId: "child-1",
			timeoutInMs: durationMs,
		}),
	} satisfies {
		[Status in Exclude<TimedWorkflowRunStatus, "awaiting_task_retry" | "awaiting_fix">]: (
			durationMs: number
		) => Extract<WorkflowRunStateRequest, { status: Status }>;
	}).forEach(([status, requestWithDuration]) => {
		test(`${status}: accepts a duration that ends in the last millisecond of the year 9999`, () => {
			const state = convertDurationToTimestamp(requestWithDuration(MAX_TIMESTAMP_MS - now), now);

			expect(Object.values(state)).toContain(MAX_TIMESTAMP_MS);
		});

		test(`${status}: refuses a duration that ends after the year 9999`, () => {
			expect(() => convertDurationToTimestamp(requestWithDuration(MAX_TIMESTAMP_MS - now + 1), now)).toThrow(
				ValidationError
			);
		});
	});
});
