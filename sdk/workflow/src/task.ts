import { delay } from "@aikirun/lib/async";
import { asNonEmptyArray } from "@aikirun/lib/collection/array";
import { getCompositeId } from "@aikirun/lib/id";
import type { Logger } from "@aikirun/lib/logger";
import {
	type ObjectBuilder,
	objectOverrider,
	type PathFromObject,
	type RequireAtLeastOneProp,
	type TypeOfValueAtPath,
} from "@aikirun/lib/object";
import type { RetryStrategy } from "@aikirun/lib/retry";
import { getRetryParams } from "@aikirun/lib/retry";
import type { Serializable, SerializableError } from "@aikirun/lib/serializable";
import { createSerializableError } from "@aikirun/lib/serializable";
import { type CreateCodec, isCreateEncryptingCodec } from "@aikirun/types/infra/codec";
import { INTERNAL } from "@aikirun/types/symbols";
import type { WorkflowRunId } from "@aikirun/types/workflow/run";
import {
	ClientHasherMissingError,
	NonDeterminismError,
	WorkflowRunFailedError,
	WorkflowRunSuspendedError,
	WorkflowRunUsedInTaskHandlerError,
} from "@aikirun/types/workflow/run";
import type {
	TaskAddress,
	TaskId,
	TaskInfo,
	TaskName,
	TaskStartOptions,
	TaskStateAwaitingRetry,
	TaskStateCompleted,
} from "@aikirun/types/workflow/task";
import { TaskDefinitionOutputCodecMissingError, TaskFailedError } from "@aikirun/types/workflow/task";
import type { StandardSchemaV1 } from "@standard-schema/spec";

import type { WorkflowRun } from "./run";
import { composeCodecs, instantiateCodec, type OpaquePayloadCodec, resolveAppliedClientCodec } from "./run/codec";
import { describeDivergence } from "./run/execution/replay/divergence";
import type { TaskCallOrderTicket } from "./run/execution/task-call-order";
import type { TaskExecutionTracker } from "./run/execution/task-execution-tracker";
import { type TaskHandlerScope, taskHandlerScopeStorage } from "./run/execution/task-handler-scope";
import { isRequestInvalid, type WorkflowRunHandle } from "./run/handle/workflow-run";
import { validateWithSchema } from "./run/schema-validation";

type UnknownWorkflowRun = WorkflowRun<unknown>;
type UnknownWorkflowRunHandle = WorkflowRunHandle<unknown, unknown>;

/**
 * Defines a durable task with deterministic execution and automatic retries.
 *
 * Tasks are the boundary for side effects and nondeterministic work in a workflow.
 * A task handler may perform operations such as network requests, database writes,
 * reading the current time, or generating random values.
 *
 * Once a task completes, its result is persisted and reused during workflow
 * replay instead of executing the handler again.
 *
 * Side-effecting tasks should be idempotent because a task may be executed more
 * than once if the worker fails after the side effect succeeds but before the result
 * is durably recorded.
 *
 * Task identity is derived from the task name and its validated input, so
 * changing either can affect replay compatibility for existing workflow runs.
 *
 * @template Input - Type of task input (must be JSON serializable)
 * @template Output - Type of task output (must be JSON serializable)
 * @param params - Task configuration
 * @param params.name - Unique task name used for execution tracking
 * @param params.handler - Async function that executes the task logic
 * @returns Task instance with retry and option configuration methods
 *
 * @example
 * ```typescript
 * // Simple task without retry
 * export const sendEmail = task({
 *   name: "send-email",
 *   handler(input: { email: string; message: string }) {
 *     return emailService.send(input.email, input.message);
 *   },
 * });
 *
 * // Task with retry configuration
 * export const chargeCard = task({
 *   name: "charge-card",
 *   handler(input: { cardId: string; amount: number }) {
 *     return paymentService.charge(input.cardId, input.amount);
 *   },
 *   retry: {
 *     type: "fixed",
 *     maxAttempts: 3,
 *     delayMs: 1_000,
 *   },
 * });
 *
 * // Execute task in workflow
 * const result = await chargeCard.start(run, { cardId: "123", amount: 9999 });
 * ```
 */
export function task<Input = void, Output = void, EncodedInput = never, EncodedOutput = never>(
	params: TaskParams<Input, Output, EncodedInput, EncodedOutput> &
		Serializable<Input, "input"> &
		Serializable<Output, "output"> &
		Serializable<EncodedInput, "codec.input"> &
		Serializable<EncodedOutput, "codec.output">
): Task<Input, Output> {
	return new TaskImpl(params);
}

export type CreateTaskDefinitionCodec<EncodedInput = never, EncodedOutput = never> = RequireAtLeastOneProp<{
	input?: CreateCodec<EncodedInput>;
	output?: CreateCodec<EncodedOutput>;
}>;

export interface TaskParams<Input, Output, EncodedInput = never, EncodedOutput = never> {
	name: string;
	handler: (input: Input) => Promise<Output>;
	retry?: RetryStrategy;
	schema?: RequireAtLeastOneProp<{
		input?: StandardSchemaV1<Input>;
		output?: StandardSchemaV1<Output>;
	}>;
	/**
	 * Optional codecs for this task's input and output. Composed with the client's codec at the
	 * call site and again at consumption: definition encodes first, client wraps; decode reverses
	 * that order. Does not replace the client codec. Independent of any workflow definition codec.
	 *
	 * Each start and each replay builds its own codec from these factories, so keep any state that
	 * should outlive a start or a replay outside the factory.
	 *
	 * A completed output records whether a definition codec wrote it  (`definitionOutputCodecApplied`).
	 * Stored task inputs are never decoded, so they carry no such flag. Adding or removing an output
	 * codec on a task that has stored results is safe: readers honour the stored declaration, and
	 * refuse with `TaskDefinitionOutputCodecMissingError` when a payload was written with a definition codec
	 * that is no longer present.
	 */
	codec?: CreateTaskDefinitionCodec<EncodedInput, EncodedOutput>;
}

export interface Task<Input, Output> {
	name: TaskName;
	/** Sets one start option and returns a copy of {@link Task}. The original is unchanged. */
	with<Path extends PathFromObject<TaskStartOptions>>(
		path: Path,
		value: TypeOfValueAtPath<TaskStartOptions, Path>
	): Task<Input, Output>;
	start: (run: UnknownWorkflowRun, ...args: Input extends void ? [] : [Input]) => Promise<Output>;
}

class TaskImpl<Input, Output> implements Task<Input, Output> {
	public readonly name: TaskName;
	private readonly startOptionsBuilder: ObjectBuilder<TaskStartOptions>;

	constructor(
		private readonly params: TaskParams<Input, Output, unknown, unknown>,
		startOptionsBuilder?: ObjectBuilder<TaskStartOptions>
	) {
		this.name = params.name as TaskName;
		this.startOptionsBuilder = startOptionsBuilder ?? objectOverrider<TaskStartOptions>({ retry: this.params.retry })();
	}

	public with<Path extends PathFromObject<TaskStartOptions>>(
		path: Path,
		value: TypeOfValueAtPath<TaskStartOptions, Path>
	): Task<Input, Output> {
		return new TaskImpl(this.params, this.startOptionsBuilder.with(path, value));
	}

	public async start(run: UnknownWorkflowRun, ...args: Input extends void ? [] : [Input]): Promise<Output> {
		const executionTracker = run[INTERNAL].createTaskExecutionTracker();
		const callOrder = run[INTERNAL].claimTaskCallOrder();
		try {
			return await run[INTERNAL].handle[INTERNAL].executeIfAllowed(() =>
				this.startWithOptions(run, this.startOptionsBuilder.build(), executionTracker, callOrder, ...args)
			);
		} finally {
			callOrder.release();
			executionTracker.end();
		}
	}

	private async startWithOptions(
		run: UnknownWorkflowRun,
		startOptions: TaskStartOptions,
		executionTracker: TaskExecutionTracker,
		callOrder: TaskCallOrderTicket,
		...args: Input extends void ? [] : [Input]
	): Promise<Output> {
		const {
			logger,
			[INTERNAL]: { handle, hasher, replayManifest },
		} = run;

		const { hasher: clientHasher } = handle[INTERNAL].client[INTERNAL];
		const createInputCodec = this.params.codec?.input;
		if (createInputCodec !== undefined && isCreateEncryptingCodec(createInputCodec) && clientHasher === undefined) {
			throw new ClientHasherMissingError({ type: "task", name: this.name });
		}

		const inputRaw = args[0];
		const inputSchema = this.params.schema?.input;
		const inputSchemaValidationResult = inputSchema
			? validateWithSchema(handle, inputSchema, inputRaw, logger, "Invalid task data")
			: (inputRaw as Input);
		const input =
			inputSchemaValidationResult instanceof Promise ? await inputSchemaValidationResult : inputSchemaValidationResult;
		const inputHashResult = hasher(input);
		const inputHash = inputHashResult instanceof Promise ? await inputHashResult : inputHashResult;
		const address = getCompositeId<TaskAddress>({ name: this.name, referenceId: inputHash });

		let existingTaskInfo: TaskInfo | undefined;
		let callOrdinal: number | undefined;
		try {
			const previousCall = callOrder.waitForPrevious();
			if (previousCall) {
				await previousCall;
			}

			if (replayManifest.hasUnconsumedEntries()) {
				existingTaskInfo = replayManifest.consumeNextTask(address);
				if (!existingTaskInfo) {
					await this.throwNonDeterminismError(run, inputHash);
				}
			} else {
				callOrdinal = callOrder.claimOrdinal();
			}
		} finally {
			callOrder.release();
		}

		if (existingTaskInfo) {
			return this.getExistingTaskResult(run, executionTracker, input, existingTaskInfo);
		}

		const attempts = 1;
		const retryStrategy = startOptions.retry ?? { type: "never" };
		const inputCodec = this.resolveTaskCodec(run, this.params.codec?.input);
		const outputCodec = this.resolveTaskCodec(run, this.params.codec?.output);

		const taskInfo = await handle[INTERNAL].transitionTaskState({
			type: "create",
			taskName: this.name,
			options: startOptions,
			input: await inputCodec.encode(input),
			inputHash,
			...(callOrdinal !== undefined ? { callOrdinal } : {}),
		});

		return this.executeTask(run, executionTracker, input, taskInfo.id as TaskId, retryStrategy, attempts, outputCodec);
	}

	private async getExistingTaskResult(
		run: UnknownWorkflowRun,
		executionTracker: TaskExecutionTracker,
		input: Input,
		existingTaskInfo: TaskInfo
	) {
		const existingTaskState = existingTaskInfo.state;

		if (existingTaskState.status === "completed") {
			return this.decodeCompletedTaskOutput(run, existingTaskInfo.id as TaskId, existingTaskState);
		}

		if (existingTaskState.status === "failed") {
			throw new TaskFailedError(
				existingTaskInfo.id as TaskId,
				existingTaskInfo.attempts,
				existingTaskState.error.message
			);
		}

		existingTaskState.status satisfies "running" | "awaiting_retry";

		let attempts = existingTaskInfo.attempts;
		if (existingTaskState.status === "running") {
			// The attempt was interrupted before it produced a result, so it runs again as the same attempt.
			attempts -= 1;
		}
		const retryStrategy = existingTaskInfo.options?.retry ?? { type: "never" };
		if (existingTaskState.status === "awaiting_retry") {
			await this.assertRetryIsDue(run, executionTracker, existingTaskInfo.id as TaskId, existingTaskState);
		}

		run.logger.debug("Retrying task", {
			"aiki.taskName": this.name,
			"aiki.taskId": existingTaskInfo.id,
			"aiki.attempts": attempts,
			"aiki.taskStatus": existingTaskState.status,
		});

		return this.retryExecute(run, executionTracker, input, existingTaskInfo.id, retryStrategy, attempts);
	}

	private async retryExecute(
		run: UnknownWorkflowRun,
		executionTracker: TaskExecutionTracker,
		input: Input,
		taskId: string,
		retryStrategy: RetryStrategy,
		previousAttempts: number
	): Promise<Output> {
		const outputCodec = this.resolveTaskCodec(run, this.params.codec?.output);
		const attempts = previousAttempts + 1;

		const taskInfo = await run[INTERNAL].handle[INTERNAL].transitionTaskState({
			type: "retry",
			id: taskId,
			attempts,
		});

		return this.executeTask(run, executionTracker, input, taskInfo.id as TaskId, retryStrategy, attempts, outputCodec);
	}

	private async executeTask(
		run: UnknownWorkflowRun,
		executionTracker: TaskExecutionTracker,
		input: Input,
		taskId: TaskId,
		retryStrategy: RetryStrategy,
		attempts: number,
		outputCodec: OpaquePayloadCodec
	): Promise<Output> {
		const {
			logger,
			[INTERNAL]: { handle },
		} = run;
		const taskLogger = logger.child({
			"aiki.taskName": this.name,
			"aiki.taskId": taskId,
		});
		taskLogger.debug("Task started", { "aiki.attempts": attempts });

		const { output, lastAttempt } = await this.tryExecuteTask(
			run,
			executionTracker,
			input,
			taskId,
			retryStrategy,
			attempts,
			taskLogger
		);

		await handle[INTERNAL].transitionTaskState({
			id: taskId,
			attempts: lastAttempt,
			state: {
				status: "completed",
				output: await outputCodec.encode(output),
				definitionOutputCodecApplied: this.params.codec?.output !== undefined,
			},
		});

		taskLogger.debug("Task complete", { "aiki.attempts": lastAttempt });

		return output;
	}

	private resolveTaskCodec(
		run: UnknownWorkflowRun,
		createDefinitionCodec: CreateCodec<unknown> | undefined
	): OpaquePayloadCodec {
		const {
			logger,
			[INTERNAL]: { handle },
		} = run;
		const definitionCodec = instantiateCodec(createDefinitionCodec, logger);
		const clientCodec = resolveAppliedClientCodec(handle[INTERNAL].client, {
			runId: handle.run.id as WorkflowRunId,
			clientCodecApplied: handle.run.clientCodecApplied,
		});

		return composeCodecs(definitionCodec, clientCodec);
	}

	private async decodeCompletedTaskOutput(
		run: UnknownWorkflowRun,
		taskId: TaskId,
		state: TaskStateCompleted
	): Promise<Output> {
		const createDefinitionOutputCodec = this.params.codec?.output;
		if (state.definitionOutputCodecApplied && !createDefinitionOutputCodec) {
			throw new TaskDefinitionOutputCodecMissingError(taskId);
		}

		const codec = this.resolveTaskCodec(
			run,
			state.definitionOutputCodecApplied ? createDefinitionOutputCodec : undefined
		);
		const output = await codec.decode(state.output);

		return output as Output;
	}

	private async tryExecuteTask(
		run: UnknownWorkflowRun,
		executionTracker: TaskExecutionTracker,
		input: Input,
		taskId: TaskId,
		retryStrategy: RetryStrategy,
		currentAttempt: number,
		logger: Logger
	): Promise<{ output: Output; lastAttempt: number }> {
		const { handle, configProvider } = run[INTERNAL];
		let attempts = currentAttempt;

		while (true) {
			let outputRaw: Output;
			try {
				outputRaw = await this.executeHandler(input);
			} catch (err) {
				if (err instanceof WorkflowRunUsedInTaskHandlerError) {
					return this.failTaskAndRun(handle, { taskId, attempts, error: createSerializableError(err) }, logger);
				}

				const serializableError = createSerializableError(err);

				const retryParams = getRetryParams(attempts, retryStrategy);
				if (!retryParams.retriesLeft) {
					return this.failTask(handle, { taskId, attempts, error: serializableError }, logger);
				}

				logger.debug("Task failed. It will be retried", {
					"aiki.attempts": attempts,
					"aiki.nextAttemptInMs": retryParams.delayMs,
					"aiki.reason": serializableError.message,
				});

				if (retryParams.delayMs <= configProvider.config.maxInlineWaitMs) {
					await delay(retryParams.delayMs);
					attempts++;
					continue;
				}

				try {
					await handle[INTERNAL].transitionTaskState({
						id: taskId,
						attempts,
						state: {
							status: "awaiting_retry",
							error: serializableError,
							nextAttemptInMs: retryParams.delayMs,
						},
					});
				} catch (retryErr) {
					if (!isRequestInvalid(retryErr)) {
						throw retryErr;
					}
					logger.error("Task retry rejected, failing the task", {
						"aiki.attempts": attempts,
						"aiki.nextAttemptInMs": retryParams.delayMs,
						err: retryErr,
					});
					return this.failTask(handle, { taskId, attempts, error: serializableError }, logger);
				}
				executionTracker.awaitingRetry();
				throw new WorkflowRunSuspendedError(handle.run.id as WorkflowRunId);
			}

			let output = outputRaw;
			const outputSchema = this.params.schema?.output;
			if (outputSchema) {
				const outputSchemaValidation = outputSchema["~standard"].validate(outputRaw);
				const outputSchemaValidationResult =
					outputSchemaValidation instanceof Promise ? await outputSchemaValidation : outputSchemaValidation;
				if (outputSchemaValidationResult.issues) {
					return this.failTaskAndRun(
						handle,
						{
							taskId,
							attempts,
							error: { name: "SchemaValidationError", message: JSON.stringify(outputSchemaValidationResult.issues) },
						},
						logger
					);
				}
				output = outputSchemaValidationResult.value;
			}

			try {
				return {
					output: output !== undefined ? JSON.parse(JSON.stringify(output)) : output,
					lastAttempt: attempts,
				};
			} catch (err) {
				return this.failTaskAndRun(handle, { taskId, attempts, error: createSerializableError(err) }, logger);
			}
		}
	}

	private async executeHandler(input: Input): Promise<Output> {
		const taskHandlerScope: TaskHandlerScope = { taskName: this.name };

		let output: Output;
		try {
			output = await taskHandlerScopeStorage.run(taskHandlerScope, () => this.params.handler(input));
		} catch (err) {
			// The handler may have caught the WorkflowRunUsedInTaskHandlerError and thrown another error.
			throw taskHandlerScope.workflowRunUsedError ?? err;
		}

		// The handler may have caught the WorkflowRunUsedInTaskHandlerError and returned.
		if (taskHandlerScope.workflowRunUsedError) {
			throw taskHandlerScope.workflowRunUsedError;
		}
		return output;
	}

	private async failTask(
		handle: UnknownWorkflowRunHandle,
		params: { taskId: TaskId; attempts: number; error: SerializableError },
		logger: Logger
	): Promise<never> {
		const { taskId, attempts, error } = params;

		logger.error("Task failed", {
			"aiki.attempts": attempts,
			"aiki.reason": error.message,
		});
		await handle[INTERNAL].transitionTaskState({
			id: taskId,
			attempts,
			state: { status: "failed", error },
		});
		throw new TaskFailedError(taskId, attempts, error.message);
	}

	// The task is failed before the run. If the run's failure is not recorded, a replay finds the
	// failed task and does not run the handler again.
	private async failTaskAndRun(
		handle: UnknownWorkflowRunHandle,
		params: { taskId: TaskId; attempts: number; error: SerializableError },
		logger: Logger
	): Promise<never> {
		const { taskId, attempts, error } = params;

		logger.error("Task failed", {
			"aiki.attempts": attempts,
			"aiki.reason": error.message,
		});
		await handle[INTERNAL].transitionTaskState({
			id: taskId,
			attempts,
			state: { status: "failed", error },
		});
		await handle[INTERNAL].transitionStateOptimistic({ status: "failed", cause: "task", taskId });
		throw new WorkflowRunFailedError(handle.run.id as WorkflowRunId, handle.run.attempts);
	}

	private async throwNonDeterminismError(run: UnknownWorkflowRun, inputHash: string): Promise<never> {
		const {
			logger,
			[INTERNAL]: { handle, replayManifest },
		} = run;
		const unconsumedEntries = asNonEmptyArray(replayManifest.getUnconsumedEntries());
		const err = new NonDeterminismError(
			handle.run.id as WorkflowRunId,
			handle.run.attempts,
			describeDivergence({ type: "task", name: this.name, inputHash }, unconsumedEntries)
		);
		logger.error("Replay divergence", {
			"aiki.taskName": this.name,
			"aiki.inputHash": inputHash,
			err,
		});
		await handle[INTERNAL].transitionStateOptimistic({
			status: "failed",
			cause: "self",
			error: createSerializableError(err),
		});
		throw err;
	}

	private async assertRetryIsDue(
		run: UnknownWorkflowRun,
		executionTracker: TaskExecutionTracker,
		taskId: TaskId,
		taskState: TaskStateAwaitingRetry
	): Promise<void> {
		const {
			logger,
			[INTERNAL]: { handle, configProvider },
		} = run;
		const remainingDelayMs = taskState.nextAttemptAt - Date.now();
		if (remainingDelayMs > configProvider.config.maxInlineWaitMs) {
			executionTracker.awaitingRetry();
			logger.debug("Task retry not due, suspending", {
				"aiki.taskName": this.name,
				"aiki.taskId": taskId,
				"aiki.remainingDelayMs": remainingDelayMs,
			});
			throw new WorkflowRunSuspendedError(handle.run.id as WorkflowRunId);
		}
		if (remainingDelayMs > 0) {
			await delay(remainingDelayMs);
		}
	}
}
