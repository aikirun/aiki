import { hashInput } from "@aikirun/lib/crypto";
import type { TimestampMs } from "@aikirun/lib/timestamp";
import type { FakePublisher } from "@aikirun/testing/infra/queue";
import { asOpaquePayload } from "@aikirun/testing/payload";
import type { WorkflowStartOptions } from "@aikirun/types/workflow/run";
import { ulid } from "ulidx";

import { defaultServerHandlerConfig } from "../../config/handler";
import { defaultServerRuntimeConfig } from "../../config/runtime";
import { processImminentScheduledRuns } from "../../daemon/imminent-scheduled-runs";
import { publishPendingOutboxEntries } from "../../daemon/publish-pending-outbox-entries";
import { stallAgedOutRuns } from "../../daemon/stall-aged-out-runs";
import type { Repositories } from "../../infra/db/types";
import { computeRank } from "../../lib/rank";
import type { DaemonContext, NamespaceRequestContext } from "../../middleware/context";
import { createWorkflowRunStateMachine } from "../../service/state-machine/workflow-run-state-machine";
import { createWorkflowRunService } from "../../service/workflow-run-service";
import { withFakeClock } from "../clock";
import { handlerConfigProvider } from "../config";
import { daemonContextFactory, namespaceRequestContextFactory } from "../data-factory/middleware/context";

const seededWorkflow = { source: "user", name: "ship-orders", versionId: "v2" } as const;

const seededRunOutput = { receiptId: "rcp-3" } as const;

const seededFixableError = { name: "NonDeterminismError", message: "the code called a different task" } as const;

const publishPendingOutboxEntriesDaemonConfig = defaultServerRuntimeConfig.daemons.publishPendingOutboxEntries;

function createServices(repos: Repositories) {
	const workflowRunStateMachine = createWorkflowRunStateMachine({ repos, configProvider: handlerConfigProvider });
	const workflowRun = createWorkflowRunService({ repos });
	return { workflowRun, workflowRunStateMachine };
}

export interface SeedRunDeps {
	repos: Repositories;
	daemonContext?: DaemonContext;
	namespaceRequestContext?: NamespaceRequestContext;
}

export interface SeedRunOverrides {
	options?: WorkflowStartOptions;
	parent?: { workflowRunId: string; expectedRevision: number; sequence: number };
}

export async function seedPooledScheduledRun(deps: Pick<SeedRunDeps, "repos" | "namespaceRequestContext">) {
	const pool = "warehouse-eu";
	const seeded = await seedScheduledRun(deps, { options: { pool } });
	return { ...seeded, pool };
}

export async function seedScheduledRun(
	deps: Pick<SeedRunDeps, "repos" | "namespaceRequestContext">,
	overrides?: SeedRunOverrides
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const services = createServices(repos);

	const input = { orderId: "order-7" };
	const inputHash = hashInput(input);
	const runId = await services.workflowRun.createWorkflowRun(namespaceRequestContext, {
		name: seededWorkflow.name,
		versionId: seededWorkflow.versionId,
		input: asOpaquePayload(input),
		inputHash: { value: inputHash },
		clientHasherApplied: false,
		clientCodecApplied: false,
		definitionInputCodecApplied: false,
		options: overrides?.options,
		parent: overrides?.parent,
	});

	return {
		runId,
		inputHash,
		revisionWhenScheduled: 0,
		attemptsWhenScheduled: 1,
		workflowSource: seededWorkflow.source,
		workflowName: seededWorkflow.name,
		workflowVersionId: seededWorkflow.versionId,
	};
}

export async function seedPooledQueuedRun(deps: SeedRunDeps) {
	const pool = "warehouse-eu";
	const seeded = await seedQueuedRun(deps, { options: { pool } });
	return { ...seeded, pool };
}

export async function seedQueuedRun(deps: SeedRunDeps, overrides?: SeedRunOverrides) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();

	const { runId, inputHash } = await seedScheduledRun({ repos, namespaceRequestContext }, overrides);

	const daemonContext = deps.daemonContext ?? daemonContextFactory.build();

	await processImminentScheduledRuns(
		daemonContext,
		{ repos },
		{
			pageSize: 100,
			lookaheadWindowMs: 0,
			overshootMs: 0,
			republishBackoff: publishPendingOutboxEntriesDaemonConfig.republishBackoff,
			chunk: { size: 100, maxConcurrency: 10 },
		}
	);

	const outboxRow = await repos.workflowRunOutbox.getByWorkflowRunId({
		namespaceId: namespaceRequestContext.namespaceId,
		workflowRunId: runId,
	});
	if (!outboxRow) {
		throw new Error(`Outbox row not found for run: ${runId}`);
	}

	return {
		runId,
		inputHash,
		revisionWhenQueued: 1,
		attemptsWhenQueued: 1,
		outboxRowId: outboxRow.id,
		workflowSource: seededWorkflow.source,
		workflowName: seededWorkflow.name,
		workflowVersionId: seededWorkflow.versionId,
	};
}

export async function claimRun(deps: { context: NamespaceRequestContext; repos: Repositories; runId: string }) {
	const { context, repos, runId } = deps;
	const services = createServices(repos);

	const result = await repos.workflowRun.getByIdWithState({ namespaceId: context.namespaceId, id: runId });
	if (!result) {
		throw new Error(`Run not found: ${runId}`);
	}

	const claim = await services.workflowRunStateMachine.transitionState(context, {
		type: "optimistic",
		id: runId,
		state: { status: "running" },
		expectedRevision: result.run.revision,
	});

	return { revisionWhenClaimed: claim.revision, attemptsWhenClaimed: claim.attempts };
}

export async function completeRun(deps: {
	context: NamespaceRequestContext;
	repos: Repositories;
	runId: string;
	expectedRevision: number;
}) {
	const { context, repos, runId, expectedRevision } = deps;
	const services = createServices(repos);

	const completion = await services.workflowRunStateMachine.transitionState(context, {
		type: "optimistic",
		id: runId,
		state: { status: "completed", output: asOpaquePayload(seededRunOutput), definitionOutputCodecApplied: false },
		expectedRevision,
	});

	return { revisionWhenCompleted: completion.revision };
}

export async function seedClaimedRun(deps: SeedRunDeps & { publisher: FakePublisher }, overrides?: SeedRunOverrides) {
	const { repos, publisher } = deps;
	const daemonContext = deps.daemonContext ?? daemonContextFactory.build();
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedQueuedRun(deps, overrides);

	await publishPendingOutboxEntries(daemonContext, { repos, publisher }, publishPendingOutboxEntriesDaemonConfig);

	const claim = await claimRun({ context: namespaceRequestContext, repos, runId: seeded.runId });
	return { ...seeded, ...claim };
}

export async function seedCompletedRun(
	deps: SeedRunDeps & { publisher: FakePublisher },
	overrides?: SeedRunOverrides & { output?: unknown }
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedClaimedRun({ ...deps, namespaceRequestContext }, overrides);

	const output = overrides && "output" in overrides ? overrides.output : seededRunOutput;

	const services = createServices(repos);
	await services.workflowRunStateMachine.transitionState(namespaceRequestContext, {
		type: "optimistic",
		id: seeded.runId,
		state: { status: "completed", output: asOpaquePayload(output), definitionOutputCodecApplied: false },
		expectedRevision: seeded.revisionWhenClaimed,
	});

	return { ...seeded, runOutput: output };
}

export async function seedPublishedRun(deps: SeedRunDeps & { publisher: FakePublisher }) {
	const { repos, publisher } = deps;
	const daemonContext = deps.daemonContext ?? daemonContextFactory.build();
	const seeded = await seedQueuedRun(deps);

	await publishPendingOutboxEntries(daemonContext, { repos, publisher }, publishPendingOutboxEntriesDaemonConfig);

	return seeded;
}

export async function seedAwaitingEventRun(
	deps: SeedRunDeps & { publisher: FakePublisher },
	params: { eventName: string; timeoutInMs?: number }
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedClaimedRun({ ...deps, namespaceRequestContext });

	const services = createServices(repos);
	const suspendedRun = await services.workflowRunStateMachine.transitionState(namespaceRequestContext, {
		type: "optimistic",
		id: seeded.runId,
		state: { status: "awaiting_event", eventName: params.eventName, timeoutInMs: params.timeoutInMs },
		expectedRevision: seeded.revisionWhenClaimed,
		expectedSignalSequence: 0,
	});

	return { ...seeded, eventName: params.eventName, revisionWhenSuspended: suspendedRun.revision };
}

export async function seedSleepingRun(
	deps: SeedRunDeps & { publisher: FakePublisher },
	params: { durationMs: number },
	overrides?: SeedRunOverrides
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedClaimedRun({ ...deps, namespaceRequestContext }, overrides);

	const services = createServices(repos);
	const sleepStartedAt = Date.now() as TimestampMs;
	const asleep = await withFakeClock(sleepStartedAt, () =>
		services.workflowRunStateMachine.transitionState(namespaceRequestContext, {
			type: "optimistic",
			id: seeded.runId,
			state: { status: "sleeping", durationMs: params.durationMs },
			expectedRevision: seeded.revisionWhenClaimed,
		})
	);

	return {
		...seeded,
		wakeupAt: (sleepStartedAt + params.durationMs) as TimestampMs,
		revisionWhenAsleep: asleep.revision,
	};
}

export async function seedStalledRun(deps: SeedRunDeps, overrides?: SeedRunOverrides) {
	const daemonContext = deps.daemonContext ?? daemonContextFactory.build();
	const seeded = await withFakeClock(1 as TimestampMs, () => seedQueuedRun(deps, overrides));

	await stallAgedOutRuns(
		daemonContext,
		{ repos: deps.repos },
		{ maxAgeMs: 60_000, pageSize: 100, chunk: { size: 100, maxConcurrency: 10 } }
	);

	return {
		runId: seeded.runId,
		revisionWhenStalled: seeded.revisionWhenQueued + 1,
		workflowSource: seeded.workflowSource,
		workflowName: seeded.workflowName,
		workflowVersionId: seeded.workflowVersionId,
	};
}

export async function seedPausedRun(deps: SeedRunDeps & { publisher: FakePublisher }, overrides?: SeedRunOverrides) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedClaimedRun({ ...deps, namespaceRequestContext }, overrides);

	const services = createServices(repos);
	const paused = await services.workflowRunStateMachine.transitionState(namespaceRequestContext, {
		type: "pessimistic",
		id: seeded.runId,
		state: { status: "paused" },
	});

	return { ...seeded, revisionWhenPaused: paused.revision };
}

/** A run suspended in `awaiting_retry` on its own error, due at the authored instant. */
export async function seedAwaitingRetryRun(
	deps: SeedRunDeps & { publisher: FakePublisher },
	params: { nextAttemptAt: number },
	overrides?: SeedRunOverrides
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedClaimedRun({ ...deps, namespaceRequestContext }, overrides);

	const services = createServices(repos);
	// The transition takes a relative delay, so a frozen clock turns the authored absolute
	// due time into that delay. Frozen at 1, not 0: bun's setSystemTime treats the zero
	// timestamp as a reset to the real clock.
	const suspendedRun = await withFakeClock(1, () =>
		services.workflowRunStateMachine.transitionState(namespaceRequestContext, {
			type: "optimistic",
			id: seeded.runId,
			state: {
				status: "awaiting_retry",
				cause: "self",
				error: { name: "Error", message: "inventory service unavailable" },
				nextAttemptInMs: params.nextAttemptAt - 1,
			},
			expectedRevision: seeded.revisionWhenClaimed,
		})
	);

	return { ...seeded, nextAttemptAt: params.nextAttemptAt, revisionWhenSuspended: suspendedRun.revision };
}

/** A run that first hit an error needing a fix at the authored instant, due for its first recheck. */
export async function seedAwaitingFixRun(
	deps: SeedRunDeps & { publisher: FakePublisher },
	params: { startedAwaitingFixAt: number },
	overrides?: SeedRunOverrides
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedClaimedRun({ ...deps, namespaceRequestContext }, overrides);

	const services = createServices(repos);
	const suspendedRun = await withFakeClock(params.startedAwaitingFixAt, () =>
		services.workflowRunStateMachine.transitionState(namespaceRequestContext, {
			type: "optimistic",
			id: seeded.runId,
			state: { status: "awaiting_fix", error: seededFixableError },
			expectedRevision: seeded.revisionWhenClaimed,
		})
	);

	return {
		...seeded,
		startedAwaitingFixAt: params.startedAwaitingFixAt as TimestampMs,
		nextAttemptAt: (params.startedAwaitingFixAt +
			defaultServerHandlerConfig.awaitingFix.recheckBackoff.baseDelayMs) as TimestampMs,
		revisionWhenSuspended: suspendedRun.revision,
	};
}

/**
 * A run in `awaiting_fix` that was queued again to check whether the fix has shipped.
 * It is queued through the repositories, because no daemon queues runs from `awaiting_fix`.
 */
export async function seedQueuedRecheckRun(
	deps: SeedRunDeps & { publisher: FakePublisher },
	params: { startedAwaitingFixAt: number },
	overrides?: SeedRunOverrides
) {
	const { repos } = deps;
	const daemonContext = deps.daemonContext ?? daemonContextFactory.build();
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedAwaitingFixRun({ ...deps, namespaceRequestContext }, params, overrides);

	const stateTransitionId = ulid();
	const revisionWhenRequeued = seeded.revisionWhenSuspended + 1;
	const rank = computeRank({ dueAt: seeded.nextAttemptAt });
	await repos.transaction(async (txRepos) => {
		await txRepos.workflowRun.bulkTransitionToQueued(daemonContext, "awaiting_fix", [
			{ filter: { id: seeded.runId, revision: seeded.revisionWhenSuspended }, update: { stateTransitionId } },
		]);
		await txRepos.workflowRunOrTaskStateTransition.append({
			id: stateTransitionId,
			workflowRunId: seeded.runId,
			type: "workflow_run",
			attempt: seeded.attemptsWhenClaimed,
			revision: revisionWhenRequeued,
			state: { status: "queued", reason: "retry" },
		});
		await txRepos.workflowRunOutbox.createBatch(daemonContext, [
			{
				id: ulid(),
				namespaceId: namespaceRequestContext.namespaceId,
				workflowRunId: seeded.runId,
				workflowSource: seeded.workflowSource,
				workflowName: seeded.workflowName,
				workflowVersionId: seeded.workflowVersionId,
				status: "pending",
				rank,
				nextPublishAttemptRank: rank,
			},
		]);
	});

	return { ...seeded, revisionWhenRequeued };
}

/** A run whose recheck a worker has claimed. */
export async function seedClaimedRecheckRun(
	deps: SeedRunDeps & { publisher: FakePublisher },
	params: { startedAwaitingFixAt: number },
	overrides?: SeedRunOverrides
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedQueuedRecheckRun({ ...deps, namespaceRequestContext }, params, overrides);

	const claim = await claimRun({ context: namespaceRequestContext, repos, runId: seeded.runId });
	return { ...seeded, ...claim };
}

/** A running parent suspended on one of its running children. */
export async function seedAwaitingChildRun(
	deps: SeedRunDeps & { publisher: FakePublisher },
	params?: { timeoutInMs?: number }
) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const parent = await seedClaimedRun({ ...deps, namespaceRequestContext });
	const child = await seedClaimedRun(
		{ ...deps, namespaceRequestContext },
		{ parent: { workflowRunId: parent.runId, expectedRevision: parent.revisionWhenClaimed, sequence: 1 } }
	);

	const services = createServices(repos);
	const suspendedParent = await services.workflowRunStateMachine.transitionState(namespaceRequestContext, {
		type: "optimistic",
		id: parent.runId,
		state: { status: "awaiting_child_workflow", childWorkflowRunId: child.runId, timeoutInMs: params?.timeoutInMs },
		expectedRevision: parent.revisionWhenClaimed,
		expectedSignalSequence: 0,
	});

	return { ...parent, child, revisionWhenSuspended: suspendedParent.revision };
}

export async function seedCancelledRun(deps: SeedRunDeps & { publisher: FakePublisher }, overrides?: SeedRunOverrides) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedClaimedRun({ ...deps, namespaceRequestContext }, overrides);

	const services = createServices(repos);
	const cancelled = await services.workflowRunStateMachine.transitionState(namespaceRequestContext, {
		type: "pessimistic",
		id: seeded.runId,
		state: { status: "cancelled" },
	});

	return { ...seeded, revisionWhenCancelled: cancelled.revision };
}

export async function seedFailedRun(deps: SeedRunDeps & { publisher: FakePublisher }, overrides?: SeedRunOverrides) {
	const { repos } = deps;
	const namespaceRequestContext = deps.namespaceRequestContext ?? namespaceRequestContextFactory.build();
	const seeded = await seedClaimedRun({ ...deps, namespaceRequestContext }, overrides);

	const services = createServices(repos);
	const failed = await services.workflowRunStateMachine.transitionState(namespaceRequestContext, {
		type: "optimistic",
		id: seeded.runId,
		state: { status: "failed", cause: "self", error: { name: "Error", message: "inventory service unavailable" } },
		expectedRevision: seeded.revisionWhenClaimed,
	});

	return { ...seeded, revisionWhenFailed: failed.revision };
}
