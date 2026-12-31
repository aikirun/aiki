import { delay } from "@aikirun/lib/async";
import type { DurationObject } from "@aikirun/lib/duration";
import { toMilliseconds } from "@aikirun/lib/duration";
import type { Logger } from "@aikirun/lib/logger";
import type { DistributiveOmit } from "@aikirun/lib/object";
import type { TaskTransitionStateRequestV1 } from "@aikirun/types/api/task";
import type {
	WorkflowRunTransitionStateRequestOptimistic,
	WorkflowRunTransitionStateRequestPessimistic,
	WorkflowRunTransitionStateResponseV1,
} from "@aikirun/types/api/workflow-run";
import type { Attribute } from "@aikirun/types/attribute";
import type { ApiClient, Client } from "@aikirun/types/client";
import type { Codec } from "@aikirun/types/infra/codec";
import { INTERNAL } from "@aikirun/types/symbols";
import type {
	TerminalWorkflowRunState,
	WorkflowRunId,
	WorkflowRunRecord,
	WorkflowRunState,
	WorkflowRunStateCompleted,
} from "@aikirun/types/workflow/run";
import {
	WorkflowDefinitionCodecMissingError,
	WorkflowRunNotExecutableError,
	WorkflowRunRevisionConflictError,
	WorkflowRunStateUnknownError,
	WorkflowRunUsedInTaskHandlerError,
} from "@aikirun/types/workflow/run";
import type { TaskInfo } from "@aikirun/types/workflow/task";

import type { AttributeGroupEntries } from "../../attributes";
import {
	composeCodecs,
	type OpaquePayloadCodec,
	resolveAppliedClientCodec,
	type WorkflowDefinitionCodec,
} from "../codec";
import type { EventsDefinition } from "../event/definition";
import { createEventSenders, type EventSenders } from "../event/sender";
import { isControlFlowError } from "../execution/control-flow-error";
import { taskHandlerScopeStorage } from "../execution/task-handler-scope";

export interface WorkflowRunHandleOptions<TEvents extends EventsDefinition> {
	eventsDefinition?: TEvents;
	logger?: Logger;
	definitionCodec?: WorkflowDefinitionCodec;
}

export function workflowRunHandle<Output, Context, TEvents extends EventsDefinition>(
	client: Client<Context>,
	id: WorkflowRunId,
	options?: WorkflowRunHandleOptions<TEvents>
): Promise<WorkflowRunHandle<Output, Context, TEvents>>;

export function workflowRunHandle<Output, Context, TEvents extends EventsDefinition>(
	client: Client<Context>,
	run: WorkflowRunRecord,
	options?: WorkflowRunHandleOptions<TEvents>
): WorkflowRunHandle<Output, Context, TEvents>;

export function workflowRunHandle<Output, Context, TEvents extends EventsDefinition>(
	client: Client<Context>,
	runOrId: WorkflowRunId | WorkflowRunRecord,
	options?: WorkflowRunHandleOptions<TEvents>
): WorkflowRunHandle<Output, Context, TEvents> | Promise<WorkflowRunHandle<Output, Context, TEvents>> {
	if (typeof runOrId === "string") {
		const runId = runOrId;
		return (async () => {
			const run = (await client.api.workflowRun.getByIdV1({ id: runId })).run as WorkflowRunRecord;
			return new WorkflowRunHandleImpl(
				client,
				run,
				options?.eventsDefinition ?? ({} as TEvents),
				options?.logger ??
					client.logger.child({
						"aiki.workflowName": run.name,
						"aiki.workflowVersionId": run.versionId,
						"aiki.workflowRunId": run.id,
					}),
				options?.definitionCodec
			);
		})();
	}

	const run = runOrId;
	return new WorkflowRunHandleImpl(
		client,
		run,
		options?.eventsDefinition ?? ({} as TEvents),
		options?.logger ??
			client.logger.child({
				"aiki.workflowName": run.name,
				"aiki.workflowVersionId": run.versionId,
				"aiki.workflowRunId": run.id,
			}),
		options?.definitionCodec
	);
}

export interface WorkflowRunHandle<Output, Context, TEvents extends EventsDefinition = EventsDefinition> {
	run: Readonly<WorkflowRunRecord>;

	events: EventSenders<TEvents>;

	attributes: {
		/**
		 * Sets attributes on the run. An attribute the run already has gets the new value. The run's
		 * other attributes do not change.
		 */
		set: (attributes: AttributeGroupEntries) => Promise<void>;

		/**
		 * Removes attributes from the run, by attribute name. An attribute the run does not have is
		 * ignored. Throws if an attribute does not exist in the run's namespace.
		 */
		remove: (names: string[]) => Promise<void>;

		/** Returns all of the run's attributes, sorted by attribute name. */
		get: () => Promise<Attribute[]>;
	};

	refresh: () => Promise<void>;

	/**
	 * Waits for the workflow run to reach a terminal status by polling.
	 *
	 * Any terminal status (`completed`, `failed`, or `cancelled`) resolves the wait.
	 *
	 * Returns a result object:
	 * - `{ success: true, state }` - the run reached a terminal status; `state.status` says which
	 * - `{ success: false, cause: "timeout" }` - the wall-clock timeout elapsed (only when a
	 *   timeout option is provided); a final poll happens at the deadline before the wait gives up
	 * - `{ success: false, cause: "aborted" }` - the abort signal triggered (only when a signal
	 *   option is provided)
	 *
	 * @param options - Optional configuration for polling interval, timeout, and abort signal
	 *
	 * @example
	 * // Wait indefinitely until the run terminates
	 * const result = await handle.wait();
	 * if (result.state.status === "completed") {
	 *   console.log(result.state.output);
	 * } else {
	 *   console.log(`Run ended ${result.state.status}`);
	 * }
	 *
	 * @example
	 * // Wait with a timeout
	 * const result = await handle.wait({ timeout: { seconds: 30 } });
	 * if (!result.success) {
	 *   console.log("Timed out waiting for the run");
	 * } else if (result.state.status === "completed") {
	 *   console.log(result.state.output);
	 * }
	 *
	 * @example
	 * // Wait with an abort signal
	 * const controller = new AbortController();
	 * const result = await handle.wait({ signal: controller.signal });
	 * if (!result.success) {
	 *   console.log(`Wait ended: ${result.cause}`);
	 * }
	 */
	wait(options?: WorkflowRunWaitOptions<false, false>): Promise<WorkflowRunWaitResult<Output, false, false>>;
	wait(options: WorkflowRunWaitOptions<true, false>): Promise<WorkflowRunWaitResult<Output, true, false>>;
	wait(options: WorkflowRunWaitOptions<false, true>): Promise<WorkflowRunWaitResult<Output, false, true>>;
	wait(options: WorkflowRunWaitOptions<true, true>): Promise<WorkflowRunWaitResult<Output, true, true>>;

	cancel: (explanation?: string) => Promise<void>;

	pause: () => Promise<void>;

	resume: () => Promise<void>;

	wakeup: () => Promise<void>;

	[INTERNAL]: {
		client: Client<Context>;
		definitionCodec: WorkflowDefinitionCodec | undefined;
		transitionStateOptimistic: (state: WorkflowRunTransitionStateRequestOptimistic["state"]) => Promise<void>;
		transitionTaskState: (
			request: DistributiveOmit<
				TaskTransitionStateRequestV1,
				"workflowRunId" | "expectedWorkflowRunRevision" | "sequence"
			>
		) => Promise<TaskInfo>;
		nextSequence: () => number;
		assertExecutionAllowed: () => void;
		executeIfAllowed: <Result>(fn: () => Promise<Result>) => Promise<Result>;
		resolveInputCodec: () => OpaquePayloadCodec;
		resolveOutputCodec: (state: WorkflowRunStateCompleted) => OpaquePayloadCodec;
	};
}

export interface WorkflowRunWaitOptions<Timed extends boolean, Abortable extends boolean> {
	interval?: DurationObject;
	timeout?: Timed extends true ? DurationObject : never;
	signal?: Abortable extends true ? AbortSignal : never;
}

export type WorkflowRunWaitResultSuccess<Output> =
	| Extract<TerminalWorkflowRunState, { status: "cancelled" | "failed" }>
	| { status: "completed"; output: Output };

export type WorkflowRunWaitResult<Output, Timed extends boolean, Abortable extends boolean> = [
	Timed,
	Abortable,
] extends [false, false]
	? {
			success: true;
			state: WorkflowRunWaitResultSuccess<Output>;
		}
	:
			| {
					success: true;
					state: WorkflowRunWaitResultSuccess<Output>;
			  }
			| {
					success: false;
					cause: (Timed extends true ? "timeout" : never) | (Abortable extends true ? "aborted" : never);
			  };

export async function decodeWaitResultState<Output>(
	resolveCodec: (state: WorkflowRunStateCompleted) => OpaquePayloadCodec,
	state: TerminalWorkflowRunState
): Promise<WorkflowRunWaitResultSuccess<Output>> {
	if (state.status !== "completed") {
		return state;
	}

	return {
		status: "completed",
		output: (await resolveCodec(state).decode(state.output)) as Output,
	};
}

class WorkflowRunHandleImpl<Output, Context, TEvents extends EventsDefinition>
	implements WorkflowRunHandle<Output, Context, TEvents>
{
	private readonly api: ApiClient;
	private sequence = 0;
	private executionEndedError: Error | undefined;
	public readonly events: EventSenders<TEvents>;
	public readonly attributes: WorkflowRunHandle<Output, Context, TEvents>["attributes"];
	public readonly [INTERNAL]: WorkflowRunHandle<Output, Context, TEvents>[typeof INTERNAL];

	constructor(
		client: Client<Context>,
		private _run: WorkflowRunRecord,
		eventsDefinition: TEvents,
		private readonly logger: Logger,
		definitionCodec?: WorkflowDefinitionCodec
	) {
		this.api = client.api;
		this.events = createEventSenders(client, this._run.id, eventsDefinition, this.logger);
		this.attributes = {
			set: this.setAttributes.bind(this),
			remove: this.removeAttributes.bind(this),
			get: this.getAttributes.bind(this),
		};

		this[INTERNAL] = {
			client,
			definitionCodec,
			transitionStateOptimistic: this.transitionStateOptimistic.bind(this),
			transitionTaskState: this.transitionTaskState.bind(this),
			nextSequence: this.nextSequence.bind(this),
			assertExecutionAllowed: this.assertExecutionAllowed.bind(this),
			executeIfAllowed: this.executeIfAllowed.bind(this),
			resolveInputCodec: this.resolveInputCodec.bind(this),
			resolveOutputCodec: this.resolveOutputCodec.bind(this),
		};
	}

	private nextSequence(): number {
		this.sequence++;
		return this.sequence;
	}

	private resolveInputCodec(): OpaquePayloadCodec {
		return this.resolveSlotCodec("input", this._run.definitionInputCodecApplied, this[INTERNAL].definitionCodec?.input);
	}

	private resolveOutputCodec(state: WorkflowRunStateCompleted): OpaquePayloadCodec {
		return this.resolveSlotCodec("output", state.definitionOutputCodecApplied, this[INTERNAL].definitionCodec?.output);
	}

	private resolveSlotCodec(
		slot: "input" | "output",
		definitionCodecApplied: boolean,
		definitionCodec: Codec<unknown> | undefined
	): OpaquePayloadCodec {
		const clientCodec = resolveAppliedClientCodec(this[INTERNAL].client, {
			runId: this._run.id as WorkflowRunId,
			clientCodecApplied: this._run.clientCodecApplied,
		});
		if (definitionCodecApplied && !definitionCodec) {
			throw new WorkflowDefinitionCodecMissingError(this._run.id as WorkflowRunId, slot);
		}

		return composeCodecs(definitionCodecApplied ? definitionCodec : undefined, clientCodec);
	}

	public get run(): Readonly<WorkflowRunRecord> {
		return this._run;
	}

	public async refresh() {
		// TODO: when chunking is implemented, refresh should load only data after it's cursor
		const { run: currentRun } = await this.api.workflowRun.getByIdV1({ id: this.run.id });
		this._run = currentRun as WorkflowRunRecord;
	}

	public async wait(
		options?: WorkflowRunWaitOptions<false, false>
	): Promise<WorkflowRunWaitResult<Output, false, false>>;

	public async wait(options: WorkflowRunWaitOptions<true, false>): Promise<WorkflowRunWaitResult<Output, true, false>>;

	public async wait(options: WorkflowRunWaitOptions<false, true>): Promise<WorkflowRunWaitResult<Output, false, true>>;

	public async wait(options: WorkflowRunWaitOptions<true, true>): Promise<WorkflowRunWaitResult<Output, true, true>>;

	public async wait(
		options?: WorkflowRunWaitOptions<boolean, boolean>
	): Promise<WorkflowRunWaitResult<Output, boolean, boolean>> {
		return this.waitByPolling(options);
	}

	private async waitByPolling(
		options?: WorkflowRunWaitOptions<boolean, boolean>
	): Promise<WorkflowRunWaitResult<Output, boolean, boolean>> {
		const signal = options?.signal;
		const intervalMs = options?.interval ? toMilliseconds(options.interval) : 1_000;
		const timeoutAt = options?.timeout ? Date.now() + toMilliseconds(options.timeout) : undefined;

		let finalPoll = false;

		while (!signal?.aborted) {
			let terminated: boolean;
			try {
				const response = await this.api.workflowRun.hasTerminatedV1({ id: this._run.id });
				terminated = response.terminated;
			} catch (err) {
				this.logger.warn("Failed while checking if workflow has terminated", { err });
				terminated = false;
			}

			if (terminated) {
				// Terminal states have no exits, so a run reported terminated is terminated
				// forever: the refreshed state is a terminal state.
				await this.refresh();
				const state = this._run.state as TerminalWorkflowRunState;
				return {
					success: true,
					state: await decodeWaitResultState<Output>(this[INTERNAL].resolveOutputCodec, state),
				};
			}

			if (finalPoll) {
				return { success: false, cause: "timeout" };
			}

			let delayMs = intervalMs;
			if (timeoutAt !== undefined) {
				const remainingTimeoutMs = timeoutAt - Date.now();
				if (remainingTimeoutMs <= 0) {
					return { success: false, cause: "timeout" };
				}

				// The last sleep is capped to the remaining timeout budget, so the run gets
				// exactly one final poll at the deadline before the wait gives up, regardless
				// of timer precision.
				if (remainingTimeoutMs <= intervalMs) {
					delayMs = remainingTimeoutMs;
					finalPoll = true;
				}
			}

			try {
				await delay(delayMs, { signal });
			} catch {
				return { success: false, cause: "aborted" };
			}
		}

		return { success: false, cause: "aborted" };
	}

	public async cancel(explanation?: string): Promise<void> {
		await this.transitionStatePessimistic({ status: "cancelled", explanation });
		this.logger.info("Workflow cancelled");
	}

	public async pause(): Promise<void> {
		await this.transitionStatePessimistic({ status: "paused" });
		this.logger.info("Workflow paused");
	}

	public async resume(): Promise<void> {
		await this.transitionStatePessimistic({ status: "scheduled", scheduledInMs: 0, reason: "resumption" });
		this.logger.info("Workflow resumed");
	}

	public async wakeup(): Promise<void> {
		await this.transitionStatePessimistic({ status: "scheduled", scheduledInMs: 0, reason: "wakeup_early" });
		this.logger.info("Workflow woken up");
	}

	private async setAttributes(attributes: AttributeGroupEntries): Promise<void> {
		await this.api.workflowRun.setAttributesV1({ id: this.run.id, attributes: attributes[INTERNAL].entries });
	}

	private async removeAttributes(names: string[]): Promise<void> {
		await this.api.workflowRun.removeAttributesV1({ id: this.run.id, names });
	}

	private async getAttributes(): Promise<Attribute[]> {
		const { attributes } = await this.api.workflowRun.getAttributesV1({ id: this.run.id });
		return attributes;
	}

	private async transitionStateOptimistic(
		targetState: WorkflowRunTransitionStateRequestOptimistic["state"]
	): Promise<void> {
		try {
			let response: WorkflowRunTransitionStateResponseV1;
			if (targetState.status === "awaiting_event" || targetState.status === "awaiting_child_workflow") {
				response = await this.api.workflowRun.transitionStateV1({
					type: "optimistic",
					id: this.run.id,
					state: targetState,
					expectedRevision: this.run.revision,
					expectedSignalSequence: this.run.signalSequence,
				});
			} else {
				response = await this.api.workflowRun.transitionStateV1({
					type: "optimistic",
					id: this.run.id,
					state: targetState,
					expectedRevision: this.run.revision,
				});
			}
			this._run.revision = response.revision;
			this._run.state = response.state as WorkflowRunState;
			this._run.attempts = response.attempts;
		} catch (err) {
			if (isWorkflowRunRevisionConflictError(err)) {
				throw new WorkflowRunRevisionConflictError(this.run.id as WorkflowRunId);
			}
			if (isRequestUnanswered(err)) {
				throw new WorkflowRunStateUnknownError(this.run.id as WorkflowRunId, err);
			}
			throw err;
		}
	}

	private async transitionStatePessimistic(
		targetState: WorkflowRunTransitionStateRequestPessimistic["state"]
	): Promise<void> {
		const response = await this.api.workflowRun.transitionStateV1({
			type: "pessimistic",
			id: this.run.id,
			state: targetState,
		});
		this._run.revision = response.revision;
		this._run.state = response.state as WorkflowRunState;
		this._run.attempts = response.attempts;
	}

	private async transitionTaskState(
		request: DistributiveOmit<
			TaskTransitionStateRequestV1,
			"workflowRunId" | "expectedWorkflowRunRevision" | "sequence"
		>
	): Promise<TaskInfo> {
		try {
			const { taskInfo } = await this.api.task.transitionStateV1({
				...request,
				workflowRunId: this.run.id,
				expectedWorkflowRunRevision: this.run.revision,
				sequence: this.nextSequence(),
			});
			return taskInfo;
		} catch (err) {
			if (isWorkflowRunRevisionConflictError(err)) {
				throw new WorkflowRunRevisionConflictError(this.run.id as WorkflowRunId);
			}
			if (isRequestUnanswered(err)) {
				throw new WorkflowRunStateUnknownError(this.run.id as WorkflowRunId, err);
			}
			throw err;
		}
	}

	private assertExecutionAllowed() {
		if (this.executionEndedError) {
			throw this.executionEndedError;
		}

		const status = this.run.state.status;
		if (status !== "queued" && status !== "running") {
			throw new WorkflowRunNotExecutableError(this.run.id as WorkflowRunId, status);
		}
	}

	private async executeIfAllowed<Result>(fn: () => Promise<Result>): Promise<Result> {
		const taskHandlerScope = taskHandlerScopeStorage.getStore();
		if (taskHandlerScope) {
			const err = new WorkflowRunUsedInTaskHandlerError(this.run.id as WorkflowRunId, taskHandlerScope.taskName);
			// The task handler may catch this error, so its scope keeps it for the task to find.
			taskHandlerScope.workflowRunUsedError ??= err;
			throw err;
		}

		try {
			this.assertExecutionAllowed();
			return await fn();
		} catch (err) {
			if (isControlFlowError(err)) {
				this.executionEndedError ??= err;
			}
			throw err;
		}
	}
}

export function isWorkflowRunRevisionConflictError(err: unknown): boolean {
	return err != null && typeof err === "object" && "code" in err && err.code === "WORKFLOW_RUN_REVISION_CONFLICT";
}

/**
 * True when a request failed without the server rejecting it: no response arrived, the server
 * answered with a 5xx, or the request timed out (408) or was rate-limited (429) on the way.
 */
export function isRequestUnanswered(err: unknown): boolean {
	const status = err != null && typeof err === "object" && "status" in err ? err.status : undefined;
	return typeof status !== "number" || status >= 500 || status === 408 || status === 429;
}

/**
 * True when the server rejected the request as invalid (400). The same request is rejected
 * again however often it is sent.
 */
export function isRequestInvalid(err: unknown): boolean {
	return err != null && typeof err === "object" && "status" in err && err.status === 400;
}
