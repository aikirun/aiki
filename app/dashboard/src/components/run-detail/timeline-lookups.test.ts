import type { ChildWorkflowRunInfo, WorkflowRunState } from "@aikirun/types/workflow/run";
import type { TaskStateTransition, WorkflowRunStateTransition } from "@aikirun/types/workflow/state-transition";
import { describe, expect, test } from "vitest";

import { buildTimelineLookups, orderRows, type TaskActivity, type TimelineLookups } from "./timeline-lookups";

function runTransition(
	revision: number,
	attempt: number,
	createdAt: number,
	state: WorkflowRunState
): WorkflowRunStateTransition {
	return { id: `run-transition-${revision}`, createdAt, type: "workflow_run", attempt, revision, state };
}

function taskTransition(name: string, revision: number, sequence: number): TaskStateTransition {
	return {
		id: `${name}-${sequence}`,
		createdAt: 1,
		type: "task",
		attempt: 1,
		revision,
		sequence,
		taskId: `${name}-task`,
		taskState: { status: "running" },
	};
}

function childRun(
	name: string,
	parentWorkflowRunRevision: number,
	parentWorkflowRunSequence: number
): ChildWorkflowRunInfo {
	return {
		id: `${name}-run`,
		name,
		versionId: "1.0.0",
		inputHash: "hash",
		createdAt: 1,
		parentWorkflowRunRevision,
		parentWorkflowRunSequence,
	};
}

function taskActivity(name: string, firstSequence: number): TaskActivity {
	const runningTaskTransition = taskTransition(name, 2, firstSequence);
	return {
		taskId: runningTaskTransition.taskId,
		first: runningTaskTransition,
		last: runningTaskTransition,
		transitions: [runningTaskTransition],
	};
}

describe("buildTimelineLookups", () => {
	function buildLookups(
		transitions: Array<WorkflowRunStateTransition | TaskStateTransition>,
		children: ChildWorkflowRunInfo[]
	): TimelineLookups {
		const childWorkflowRuns: Record<string, ChildWorkflowRunInfo> = {};
		for (const child of children) {
			childWorkflowRuns[child.id] = child;
		}
		return buildTimelineLookups(transitions, childWorkflowRuns, {}, new Map(), false);
	}

	test("puts each child under the run transition at the revision it was started at", () => {
		const shipOrderChildRun = childRun("ship-order", 2, 3);
		const notifyWarehouseChildRun = childRun("notify-warehouse", 5, 1);

		expect(
			buildLookups(
				[
					runTransition(0, 1, 1_000, { status: "scheduled", scheduledAt: 0, reason: "new" }),
					runTransition(1, 1, 1_000, { status: "queued", reason: "new" }),
					runTransition(2, 1, 2_000, { status: "running" }),
					runTransition(3, 1, 3_000, { status: "sleeping", durationMs: 60_000, wakeupAt: 0 }),
					runTransition(4, 1, 63_000, { status: "queued", reason: "wakeup" }),
					runTransition(5, 1, 64_000, { status: "running" }),
				],
				[shipOrderChildRun, notifyWarehouseChildRun]
			).childrenByRunTransitionId
		).toEqual(
			new Map([
				["run-transition-2", [shipOrderChildRun]],
				["run-transition-5", [notifyWarehouseChildRun]],
			])
		);
	});

	test("leaves out a child started at a revision older than every loaded run transition", () => {
		const shipOrderChildRun = childRun("ship-order", 2, 3);
		const notifyWarehouseChildRun = childRun("notify-warehouse", 5, 1);

		expect(
			buildLookups(
				[
					runTransition(3, 1, 3_000, { status: "sleeping", durationMs: 60_000, wakeupAt: 0 }),
					runTransition(4, 1, 63_000, { status: "queued", reason: "wakeup" }),
					runTransition(5, 1, 64_000, { status: "running" }),
				],
				[shipOrderChildRun, notifyWarehouseChildRun]
			).childrenByRunTransitionId
		).toEqual(new Map([["run-transition-5", [notifyWarehouseChildRun]]]));
	});

	test("folds a Queued row into the Scheduled row before it", () => {
		const queuedNewTransition = runTransition(1, 1, 1_007, { status: "queued", reason: "new" });
		const queuedByChildTransition = runTransition(5, 1, 3_403, { status: "queued", reason: "child_workflow" });

		expect(
			buildLookups(
				[
					runTransition(0, 1, 1_000, { status: "scheduled", scheduledAt: 0, reason: "new" }),
					queuedNewTransition,
					runTransition(2, 1, 2_000, { status: "running" }),
					runTransition(3, 1, 2_500, { status: "awaiting_child_workflow", childWorkflowRunId: "ship-order-run" }),
					runTransition(4, 1, 3_400, { status: "scheduled", scheduledAt: 0, reason: "child_workflow" }),
					queuedByChildTransition,
					runTransition(6, 1, 4_000, { status: "running" }),
					runTransition(7, 1, 4_001, { status: "completed", output: undefined, definitionOutputCodecApplied: false }),
				],
				[]
			)
		).toEqual(
			expect.objectContaining({
				foldedTransitionByRunTransitionId: new Map([
					["run-transition-0", { transition: queuedNewTransition, index: 1 }],
					["run-transition-4", { transition: queuedByChildTransition, index: 5 }],
				]),
				foldedRunTransitionIds: new Set(["run-transition-1", "run-transition-5"]),
			})
		);
	});

	test("keeps the run's current state as its own row", () => {
		expect(
			buildLookups(
				[
					runTransition(0, 1, 1_000, { status: "scheduled", scheduledAt: 0, reason: "new" }),
					runTransition(1, 1, 1_007, { status: "queued", reason: "new" }),
					runTransition(2, 1, 2_000, { status: "running" }),
					runTransition(3, 1, 2_500, { status: "awaiting_child_workflow", childWorkflowRunId: "ship-order-run" }),
					runTransition(4, 1, 3_400, { status: "scheduled", scheduledAt: 0, reason: "child_workflow" }),
					runTransition(5, 1, 3_403, { status: "queued", reason: "child_workflow" }),
				],
				[]
			).foldedRunTransitionIds
		).toEqual(new Set(["run-transition-1"]));
	});

	test("keeps a row after a Scheduled row as its own row when it is not Queued", () => {
		expect(
			buildLookups(
				[
					runTransition(0, 1, 1_000, { status: "scheduled", scheduledAt: 0, reason: "new" }),
					runTransition(1, 1, 2_000, { status: "paused" }),
					runTransition(2, 1, 9_000, { status: "scheduled", scheduledAt: 0, reason: "resumption" }),
					runTransition(3, 1, 9_004, { status: "queued", reason: "resumption" }),
					runTransition(4, 1, 10_000, { status: "running" }),
				],
				[]
			).foldedRunTransitionIds
		).toEqual(new Set(["run-transition-3"]));
	});

	test("keeps a Queued row that has task transitions under it", () => {
		expect(
			buildLookups(
				[
					runTransition(0, 1, 1_000, { status: "scheduled", scheduledAt: 0, reason: "new" }),
					runTransition(1, 1, 1_007, { status: "queued", reason: "new" }),
					taskTransition("reserve-stock", 1, 1),
					runTransition(2, 1, 2_000, { status: "running" }),
				],
				[]
			).foldedRunTransitionIds
		).toEqual(new Set());
	});

	test("keeps a Queued row that has a child run under it", () => {
		expect(
			buildLookups(
				[
					runTransition(0, 1, 1_000, { status: "scheduled", scheduledAt: 0, reason: "new" }),
					runTransition(1, 1, 1_007, { status: "queued", reason: "new" }),
					runTransition(2, 1, 2_000, { status: "running" }),
				],
				[childRun("ship-order", 1, 0)]
			).foldedRunTransitionIds
		).toEqual(new Set());
	});

	test("times each row up to the run's next row", () => {
		expect(
			buildLookups(
				[
					runTransition(0, 1, 1_000, { status: "scheduled", scheduledAt: 0, reason: "new" }),
					runTransition(1, 1, 1_007, { status: "queued", reason: "new" }),
					runTransition(2, 1, 2_000, { status: "running" }),
					runTransition(3, 1, 2_500, { status: "awaiting_child_workflow", childWorkflowRunId: "ship-order-run" }),
					runTransition(4, 1, 3_400, { status: "scheduled", scheduledAt: 0, reason: "child_workflow" }),
					runTransition(5, 1, 3_403, { status: "queued", reason: "child_workflow" }),
					runTransition(6, 1, 4_000, { status: "running" }),
					runTransition(7, 1, 4_001, { status: "completed", output: undefined, definitionOutputCodecApplied: false }),
				],
				[]
			).timingByRunTransitionId
		).toEqual(
			new Map([
				["run-transition-0", { type: "scheduled", queuedAfterMs: 7, queueMs: 993 }],
				["run-transition-2", { type: "ran", ranMs: 500 }],
				["run-transition-3", { type: "waited", waitedMs: 900 }],
				["run-transition-4", { type: "scheduled", queuedAfterMs: 3, queueMs: 597 }],
				["run-transition-6", { type: "ran", ranMs: 1 }],
			])
		);
	});

	test("times a wait up to the next row, also when that row is in the next attempt", () => {
		expect(
			buildLookups(
				[
					runTransition(0, 1, 1_000, { status: "scheduled", scheduledAt: 0, reason: "new" }),
					runTransition(1, 1, 1_007, { status: "queued", reason: "new" }),
					runTransition(2, 1, 2_000, { status: "running" }),
					runTransition(3, 1, 2_500, {
						status: "awaiting_retry",
						cause: "self",
						nextAttemptAt: 0,
						error: { name: "Error", message: "boom" },
					}),
					runTransition(4, 2, 3_039, { status: "queued", reason: "retry" }),
					runTransition(5, 2, 4_000, { status: "running" }),
					runTransition(6, 2, 4_001, { status: "completed", output: undefined, definitionOutputCodecApplied: false }),
				],
				[]
			).timingByRunTransitionId
		).toEqual(
			new Map([
				["run-transition-0", { type: "scheduled", queuedAfterMs: 7, queueMs: 993 }],
				["run-transition-2", { type: "ran", ranMs: 500 }],
				["run-transition-3", { type: "waited", waitedMs: 539 }],
				["run-transition-4", { type: "queued", queueMs: 961 }],
				["run-transition-5", { type: "ran", ranMs: 1 }],
			])
		);
	});

	test("puts the queue time on the Queued row when it keeps its own row", () => {
		expect(
			buildLookups(
				[
					runTransition(0, 1, 1_000, { status: "scheduled", scheduledAt: 0, reason: "new" }),
					runTransition(1, 1, 1_007, { status: "queued", reason: "new" }),
					taskTransition("reserve-stock", 1, 1),
					runTransition(2, 1, 2_000, { status: "running" }),
				],
				[]
			).timingByRunTransitionId
		).toEqual(
			new Map([
				["run-transition-0", { type: "scheduled", queuedAfterMs: 7, queueMs: undefined }],
				["run-transition-1", { type: "queued", queueMs: 993 }],
			])
		);
	});

	test("times a Scheduled row that was never queued as a wait", () => {
		expect(
			buildLookups(
				[
					runTransition(0, 1, 1_000, { status: "scheduled", scheduledAt: 0, reason: "new" }),
					runTransition(1, 1, 7_201_000, { status: "cancelled" }),
				],
				[]
			).timingByRunTransitionId
		).toEqual(new Map([["run-transition-0", { type: "waited", waitedMs: 7_200_000 }]]));
	});

	test("leaves the queue time off a Scheduled row whose Queued row is the run's current state", () => {
		expect(
			buildLookups(
				[
					runTransition(0, 1, 1_000, { status: "scheduled", scheduledAt: 0, reason: "new" }),
					runTransition(1, 1, 1_007, { status: "queued", reason: "new" }),
				],
				[]
			).timingByRunTransitionId
		).toEqual(new Map([["run-transition-0", { type: "scheduled", queuedAfterMs: 7, queueMs: undefined }]]));
	});

	test("gives a wait what the row after it records about how the wait ended", () => {
		expect(
			buildLookups(
				[
					runTransition(0, 1, 1_000, { status: "scheduled", scheduledAt: 0, reason: "new" }),
					runTransition(1, 1, 1_007, { status: "queued", reason: "new" }),
					runTransition(2, 1, 2_000, { status: "running" }),
					runTransition(3, 1, 2_500, { status: "awaiting_event", eventName: "confirmation" }),
					runTransition(4, 1, 4_500, { status: "queued", reason: "event_wait_timeout" }),
					runTransition(5, 1, 5_000, { status: "running" }),
				],
				[]
			).wakeContextByRunTransitionId
		).toEqual(new Map([["run-transition-3", { eventDataName: "confirmation", eventTimedOut: true }]]));
	});

	test("records no timeout on a wait that the row after it says its event ended", () => {
		expect(
			buildLookups(
				[
					runTransition(0, 1, 1_000, { status: "scheduled", scheduledAt: 0, reason: "new" }),
					runTransition(1, 1, 1_007, { status: "queued", reason: "new" }),
					runTransition(2, 1, 2_000, { status: "running" }),
					runTransition(3, 1, 2_500, { status: "awaiting_event", eventName: "confirmation" }),
					runTransition(4, 1, 4_500, { status: "scheduled", scheduledAt: 0, reason: "event" }),
					runTransition(5, 1, 4_503, { status: "queued", reason: "event" }),
					runTransition(6, 1, 5_000, { status: "running" }),
				],
				[]
			).wakeContextByRunTransitionId
		).toEqual(new Map([["run-transition-3", { eventDataName: "confirmation" }]]));
	});
});

describe("orderRows", () => {
	test("orders tasks and children by the number each one started at", () => {
		const reserveStockTask = taskActivity("reserve-stock", 1);
		const sendReceiptTask = taskActivity("send-receipt", 4);
		const shipOrderChildRun = childRun("ship-order", 2, 3);
		const notifyWarehouseChildRun = childRun("notify-warehouse", 2, 6);

		expect(orderRows([reserveStockTask, sendReceiptTask], [shipOrderChildRun, notifyWarehouseChildRun])).toEqual([
			{ type: "task", taskActivity: reserveStockTask },
			{ type: "child", child: shipOrderChildRun },
			{ type: "task", taskActivity: sendReceiptTask },
			{ type: "child", child: notifyWarehouseChildRun },
		]);
	});

	test("puts a child after a task that started at the same number", () => {
		const reserveStockTask = taskActivity("reserve-stock", 1);
		const shipOrderChildRun = childRun("ship-order", 2, 1);

		expect(orderRows([reserveStockTask], [shipOrderChildRun])).toEqual([
			{ type: "task", taskActivity: reserveStockTask },
			{ type: "child", child: shipOrderChildRun },
		]);
	});
});
