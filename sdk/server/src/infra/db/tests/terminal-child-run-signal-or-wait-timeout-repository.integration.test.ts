import type { TimestampMs } from "@aikirun/lib/timestamp";
import { asOpaquePayload } from "@aikirun/testing/payload";
import { describe, expect, test } from "vitest";

import { createWorkflowRunStateMachine } from "../../../service/state-machine/workflow-run-state-machine";
import { withFakeClock } from "../../../testing/clock";
import { handlerConfigProvider } from "../../../testing/config";
import { createServiceHarness, type ServiceHarnessDeps } from "../../../testing/harness";
import { seedClaimedRun } from "../../../testing/seed/run";

const withHarness = createServiceHarness();

const ONE_MINUTE = 60_000;

function seedClaimedChildRun(
	deps: Pick<ServiceHarnessDeps, "context" | "repos" | "publisher">,
	parent: { runId: string; revisionWhenClaimed: number }
) {
	const { context, repos, publisher } = deps;
	return seedClaimedRun(
		{ namespaceRequestContext: context, repos, publisher },
		{ parent: { workflowRunId: parent.runId, expectedRevision: parent.revisionWhenClaimed, sequence: 1 } }
	);
}

/** Completes a child with the authored output; the transition writes the parent's wait row. */
async function completeChildRun(
	deps: Pick<ServiceHarnessDeps, "context" | "repos">,
	params: { runId: string; expectedRevision: number; output: unknown }
): Promise<void> {
	const { context, repos } = deps;
	const stateMachine = createWorkflowRunStateMachine({ repos, configProvider: handlerConfigProvider });
	await stateMachine.transitionState(context, {
		type: "optimistic",
		id: params.runId,
		state: { status: "completed", output: asOpaquePayload(params.output), definitionOutputCodecApplied: false },
		expectedRevision: params.expectedRevision,
	});
}

describe("terminal child run signal or wait timeout repository listByParentRunIdWithChildState", () => {
	test("lists the parent's waits in id order with each child's state", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const deps = { context, repos, publisher };
			const parent = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const firstChild = await seedClaimedChildRun(deps, parent);
			const secondChild = await seedClaimedChildRun(deps, parent);
			const otherParent = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const otherChild = await seedClaimedChildRun(deps, otherParent);
			await completeChildRun(deps, {
				runId: otherChild.runId,
				expectedRevision: otherChild.revisionWhenClaimed,
				output: { receiptId: "rcp-9" },
			});

			const base = Date.now();
			await withFakeClock(base, () =>
				completeChildRun(deps, {
					runId: firstChild.runId,
					expectedRevision: firstChild.revisionWhenClaimed,
					output: { receiptId: "rcp-1" },
				})
			);
			await withFakeClock(base + ONE_MINUTE, () =>
				completeChildRun(deps, {
					runId: secondChild.runId,
					expectedRevision: secondChild.revisionWhenClaimed,
					output: { receiptId: "rcp-2" },
				})
			);

			expect(await repos.terminalChildRunSignalOrWaitTimeout.listByParentRunIdWithChildState(parent.runId)).toEqual([
				expect.objectContaining({
					parentWorkflowRunId: parent.runId,
					childWorkflowRunId: firstChild.runId,
					type: "terminal_child_run_signal",
					timedOutAt: null,
					signalSequence: 1,
					childWorkflowRunState: {
						status: "completed",
						output: { receiptId: "rcp-1" },
						definitionOutputCodecApplied: false,
					},
				}),
				expect.objectContaining({
					parentWorkflowRunId: parent.runId,
					childWorkflowRunId: secondChild.runId,
					type: "terminal_child_run_signal",
					timedOutAt: null,
					signalSequence: 2,
					childWorkflowRunState: {
						status: "completed",
						output: { receiptId: "rcp-2" },
						definitionOutputCodecApplied: false,
					},
				}),
			]);
		}));

	test("a completed child's state carries the output key", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const deps = { context, repos, publisher };
			const parent = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const child = await seedClaimedChildRun(deps, parent);
			await completeChildRun(deps, {
				runId: child.runId,
				expectedRevision: child.revisionWhenClaimed,
				output: undefined,
			});

			const waits = await repos.terminalChildRunSignalOrWaitTimeout.listByParentRunIdWithChildState(parent.runId);

			const childState = waits.find((wait) => wait.childWorkflowRunId === child.runId)?.childWorkflowRunState;
			expect(childState).toHaveProperty("output");
			expect(childState).toEqual({ status: "completed", output: undefined, definitionOutputCodecApplied: false });
		}));

	test("a wait without a child transition has no child state", () =>
		withHarness(async ({ context, repos, publisher }) => {
			const deps = { context, repos, publisher };
			const parent = await seedClaimedRun({ namespaceRequestContext: context, repos, publisher });
			const child = await seedClaimedChildRun(deps, parent);
			const timedOutAt = 1_000_000 as TimestampMs;
			await repos.terminalChildRunSignalOrWaitTimeout.insert({
				id: "01-timed-out-wait",
				parentWorkflowRunId: parent.runId,
				childWorkflowRunId: child.runId,
				type: "timeout",
				timedOutAt,
			});

			expect(await repos.terminalChildRunSignalOrWaitTimeout.listByParentRunIdWithChildState(parent.runId)).toEqual([
				expect.objectContaining({
					id: "01-timed-out-wait",
					parentWorkflowRunId: parent.runId,
					childWorkflowRunId: child.runId,
					type: "timeout",
					timedOutAt,
					childWorkflowRunState: null,
					childWorkflowRunStateTransitionId: null,
					signalSequence: null,
				}),
			]);
		}));
});
