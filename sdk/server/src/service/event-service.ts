import { NotFoundError } from "@aikirun/lib/error";
import { propsRequiredNonNull } from "@aikirun/lib/object";
import type { OpaquePayload } from "@aikirun/types/payload";
import {
	type EventMulticastResult,
	type EventReference,
	isTerminalWorkflowRunStatus,
	type WorkflowRunId,
} from "@aikirun/types/workflow/run";
import { ulid } from "ulidx";

import type { WorkflowRunStateMachine } from "./state-machine/workflow-run-state-machine";
import { WorkflowRunTerminatedError } from "../errors";
import type { Repositories, TxRepositories } from "../infra/db/types";
import type { EventOrWaitTimeoutRowInsert } from "../infra/db/types/event-or-wait-timeout";
import { runConcurrentlyInSpans } from "../lib/span-concurrency";
import type { NamespaceRequestContext } from "../middleware/context";

export interface EventServiceDeps {
	repos: Repositories;
	workflowRunStateMachine: WorkflowRunStateMachine;
}

export interface EventSendParams {
	eventName: string;
	data: OpaquePayload | undefined;
	clientCodecApplied: boolean;
	reference: EventReference | undefined;
}

export const createEventService = ({ repos, workflowRunStateMachine }: EventServiceDeps) => ({
	async sendEventToWorkflowRun(
		context: NamespaceRequestContext,
		params: EventSendParams & { runId: WorkflowRunId }
	): Promise<void> {
		return repos.transaction(async (txRepos) =>
			sendEventToWorkflowRunInTx(context, params, txRepos, workflowRunStateMachine)
		);
	},

	async multicastEventToWorkflowRuns(
		context: NamespaceRequestContext,
		params: EventSendParams & { runIds: WorkflowRunId[] }
	): Promise<EventMulticastResult> {
		const { runIds, eventName, data, clientCodecApplied, reference } = params;

		const uniqueRunIds = Array.from(new Set(runIds));
		const sentIds: string[] = [];
		const failedIds: string[] = [];

		await runConcurrentlyInSpans(context, uniqueRunIds, async (runId, spanCtx) => {
			try {
				await repos.transaction(async (txRepos) =>
					sendEventToWorkflowRunInTx(
						spanCtx,
						{ runId, eventName, data, clientCodecApplied, reference },
						txRepos,
						workflowRunStateMachine
					)
				);
				sentIds.push(runId);
			} catch (err) {
				spanCtx.logger.warn("Failed to send event to workflow run", { "aiki.runId": runId, err });
				failedIds.push(runId);
			}
		});

		return { sentIds, failedIds };
	},
});

export type EventService = ReturnType<typeof createEventService>;

async function sendEventToWorkflowRunInTx(
	context: NamespaceRequestContext,
	params: EventSendParams & { runId: WorkflowRunId },
	txRepos: TxRepositories,
	workflowRunStateMachine: WorkflowRunStateMachine
) {
	const { runId, eventName, data, clientCodecApplied, reference } = params;
	const { namespaceId } = context;

	// acquire lock on run row so that the wakeup is never lost if its current status
	// is running but there is a concurrent state transition moving it to awaiting_event
	const runWithState = await txRepos.workflowRun.incrementSignalSequence({ namespaceId, id: runId });
	if (!runWithState) {
		throw new NotFoundError(`Workflow run not found: ${runId}`);
	}
	const { run, state } = runWithState;
	if (isTerminalWorkflowRunStatus(run.status)) {
		throw new WorkflowRunTerminatedError(runId, run.status);
	}

	const eventEntry: EventOrWaitTimeoutRowInsert = {
		id: ulid(),
		workflowRunId: runId,
		name: eventName,
		type: "event",
		referenceId: reference?.id,
		signalSequence: run.signalSequence,
		data,
		clientCodecApplied,
	};
	if (propsRequiredNonNull(eventEntry, "referenceId")) {
		const recorded = await txRepos.eventOrWaitTimeout.insertIfMissing(eventEntry);
		if (!recorded) {
			return;
		}
	} else {
		await txRepos.eventOrWaitTimeout.insert(eventEntry);
	}

	if (run.status !== "awaiting_event") {
		return;
	}

	if (state.status === "awaiting_event" && state.eventName === eventName) {
		await workflowRunStateMachine.transitionState(
			context,
			{
				type: "optimistic",
				id: runId,
				state: { status: "scheduled", scheduledInMs: 0, reason: "event" },
				expectedRevision: run.revision,
			},
			txRepos
		);
	}
}
