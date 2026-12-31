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
import { createSerializableError } from "@aikirun/lib/serializable";
import type { WorkflowRunStateAwaitingRetryRequest } from "@aikirun/types/api/workflow-run";
import type { AttributeEntry } from "@aikirun/types/attribute";
import type { Client } from "@aikirun/types/client";
import { isCreateEncryptingCodec } from "@aikirun/types/infra/codec";
import { INTERNAL } from "@aikirun/types/symbols";
import { SchemaValidationError } from "@aikirun/types/validator";
import type { WorkflowName, WorkflowVersionId } from "@aikirun/types/workflow";
import type {
	ReplayableCall,
	ReplayManifest,
	WorkflowRunAddress,
	WorkflowRunId,
	WorkflowRunOptions,
	WorkflowRunRecord,
	WorkflowRunStateFailed,
	WorkflowStartOptions,
} from "@aikirun/types/workflow/run";
import {
	AttributesRejectedError,
	ChildWorkflowRunClientCodecSkippedError,
	ClientHasherMissingError,
	NonDeterminismError,
	WorkflowRunFailedError,
	WorkflowRunRevisionConflictError,
	WorkflowRunStateUnknownError,
	WorkflowRunSuspendedError,
} from "@aikirun/types/workflow/run";
import { TaskFailedError } from "@aikirun/types/workflow/task";
import type { StandardSchemaV1 } from "@standard-schema/spec";

import type { AttributeGroupEntries } from "./attributes";
import type { WorkflowRun } from "./run";
import {
	type CreateWorkflowDefinitionCodec,
	composeCodecs,
	instantiateWorkflowDefinitionCodec,
	resolveAppliedClientCodec,
	resolveWorkflowInputCodec,
} from "./run/codec";
import type { EventsDefinition } from "./run/event/definition";
import { createEventMulticasters, type EventMulticasters } from "./run/event/multicaster";
import { isControlFlowError } from "./run/execution/control-flow-error";
import { describeDivergence } from "./run/execution/replay/divergence";
import { type ChildWorkflowRunHandle, childWorkflowRunHandle } from "./run/handle/child-workflow-run";
import {
	isRequestInvalid,
	isRequestUnanswered,
	isWorkflowRunRevisionConflictError,
	type WorkflowRunHandle,
	workflowRunHandle,
} from "./run/handle/workflow-run";
import { hashWorkflowRunInput } from "./run/hasher";
import { summarizeSchemaIssues, validateWithSchema } from "./run/schema-validation";

export interface WorkflowVersionParams<
	Input,
	Output,
	Context,
	TEvents extends EventsDefinition,
	EncodedInput = never,
	EncodedOutput = never,
> {
	handler: (run: Readonly<WorkflowRun<Context, TEvents>>, input: Input) => Promise<Output>;
	events?: TEvents;
	retry?: RetryStrategy;
	schema?: RequireAtLeastOneProp<{
		input?: StandardSchemaV1<Input>;
		output?: StandardSchemaV1<Output>;
	}>;
	/**
	 * Optional codecs for this version's workflow input and output. Composed with the client's
	 * codec at the call site and again at consumption: definition encodes first, client wraps;
	 * decode reverses that order. Does not replace the client codec, and does not apply to task
	 * payloads or events — tasks declare their own definition codecs.
	 *
	 * Each handle and each execution builds its own codec from these factories, so keep any state
	 * that should outlive a handle or an execution outside the factory.
	 *
	 * Every payload a definition codec writes records whether it did (`definitionInputCodecApplied` /
	 * `definitionOutputCodecApplied`).
	 * Adding or removing a codec on a version that has stored runs or schedules is safe: readers
	 * honour the stored declaration, and refuse with `WorkflowDefinitionCodecMissingError` when a
	 * payload was written with a definition codec that is no longer present.
	 */
	codec?: CreateWorkflowDefinitionCodec<EncodedInput, EncodedOutput>;
}

interface WorkflowStartOptionsWithAttributes extends WorkflowStartOptions {
	/**
	 * Attributes for the run, made with `attributes({ ... }).from({ ... })`. Pass a list to use
	 * attributes from several groups.
	 *
	 * They are only given to a new run. When `reference.id` belongs to a run that already exists,
	 * the start returns that run and ignores these attributes.
	 */
	attributes?: AttributeGroupEntries | AttributeGroupEntries[];
}

export interface WorkflowVersion<Input, Output, Context, TEvents extends EventsDefinition = EventsDefinition> {
	name: WorkflowName;
	versionId: WorkflowVersionId;
	events: EventMulticasters<TEvents>;

	/**
	 * Sets one option and returns a copy. The original is unchanged.
	 *
	 * Which type comes back depends on what the option answers. `retry` answers "if this fails, try
	 * three more times"; `pool` answers "run on this kind of workers"; `clientCodecPolicy` answers
	 * "store this run's payloads with or without the client's codec applied". Answers like those fit any run, so
	 * setting one — see {@link WorkflowRunOptions} — returns a {@link WorkflowVersion}, which you can
	 * go on starting as often as you like.
	 *
	 * `reference` answers "this particular run is order-123"; `delay` answers "execute this particular run five minutes from now".
	 * Both are about one particular run, so setting one returns a {@link WorkflowVersionStart}:
	 * that single start, and nothing else. Anything that mints or executes many runs from one version
	 * e.g. a schedule or a worker, will not accept {@link WorkflowVersionStart}.
	 *
	 * Setting `attributes` also returns a {@link WorkflowVersionStart}, because a schedule cannot set
	 * attributes on the runs it creates yet.
	 */
	with<Path extends PathFromObject<WorkflowStartOptionsWithAttributes>>(
		path: Path,
		value: TypeOfValueAtPath<WorkflowStartOptionsWithAttributes, Path>
	): WorkflowVersionWith<Path, Input, Output, Context, TEvents>;

	start(
		client: Client<Context>,
		...args: Input extends void ? [] : [Input]
	): Promise<WorkflowRunHandle<Output, Context, TEvents>>;

	startAsChild<ParentEvents extends EventsDefinition>(
		parentRun: WorkflowRun<Context, ParentEvents>,
		...args: Input extends void ? [] : [Input]
	): Promise<ChildWorkflowRunHandle<Output, Context, TEvents>>;

	getHandleById(client: Client<Context>, runId: string): Promise<WorkflowRunHandle<Output, Context, TEvents>>;

	getHandleByReferenceId(
		client: Client<Context>,
		referenceId: string
	): Promise<WorkflowRunHandle<Output, Context, TEvents>>;

	[INTERNAL]: {
		eventsDefinition: TEvents;
		handler: (run: Omit<WorkflowRun<Context, TEvents>, "context">, input: Input) => Promise<void>;
		runOptions: () => WorkflowRunOptions;
		codec: CreateWorkflowDefinitionCodec<unknown, unknown> | undefined;
	};
}

/** Which of the two types {@link WorkflowVersion.with} gives back, decided by the option you set. */
export type WorkflowVersionWith<Path, Input, Output, Context, TEvents extends EventsDefinition> =
	Path extends PathFromObject<WorkflowRunOptions>
		? WorkflowVersion<Input, Output, Context, TEvents>
		: WorkflowVersionStart<Input, Output, Context, TEvents>;

/**
 * A {@link WorkflowVersion} pinned to one start.
 *
 * You get one by setting an option about one particular run — `reference` names the run, `delay`
 * says when it goes. Everything a version can do is still here save one thing: a schedule
 * or a worker will not take it. A schedule creates its own starts, one per tick, and has no use for
 * yours; a worker never starts anything at all — it executes runs that already exist, carrying the
 * options recorded on them when they were created.
 */
export interface WorkflowVersionStart<Input, Output, Context, TEvents extends EventsDefinition = EventsDefinition>
	extends Omit<WorkflowVersion<Input, Output, Context, TEvents>, typeof INTERNAL | "with"> {
	with<Path extends PathFromObject<WorkflowStartOptionsWithAttributes>>(
		path: Path,
		value: TypeOfValueAtPath<WorkflowStartOptionsWithAttributes, Path>
	): WorkflowVersionStart<Input, Output, Context, TEvents>;
}

// biome-ignore lint/suspicious/noExplicitAny: I want any workflow
export type AnyWorkflowVersion = WorkflowVersion<any, any, any, any>;

export class WorkflowVersionImpl<Input, Output, Context, TEvents extends EventsDefinition>
	implements WorkflowVersion<Input, Output, Context, TEvents>
{
	public readonly events: EventMulticasters<TEvents>;
	public readonly [INTERNAL]: WorkflowVersion<Input, Output, Context, TEvents>[typeof INTERNAL];
	private readonly optionsBuilder: ObjectBuilder<WorkflowStartOptionsWithAttributes>;

	constructor(
		public readonly name: WorkflowName,
		public readonly versionId: WorkflowVersionId,
		private readonly params: WorkflowVersionParams<Input, Output, Context, TEvents, unknown, unknown>,
		optionsBuilder?: ObjectBuilder<WorkflowStartOptionsWithAttributes>
	) {
		const eventsDefinition = this.params.events ?? ({} as TEvents);
		this.events = createEventMulticasters(this.name, this.versionId, eventsDefinition);
		this.optionsBuilder =
			optionsBuilder ?? objectOverrider<WorkflowStartOptionsWithAttributes>({ retry: this.params.retry })();
		this[INTERNAL] = {
			eventsDefinition,
			handler: this.handler.bind(this),
			runOptions: this.runOptions.bind(this),
			codec: this.params.codec,
		};
	}

	private runOptions(): WorkflowRunOptions {
		const { retry, pool, priority, clientCodecPolicy } = this.optionsBuilder.build();
		return { retry, pool, priority, clientCodecPolicy };
	}

	public with<Path extends PathFromObject<WorkflowStartOptionsWithAttributes>>(
		path: Path,
		value: TypeOfValueAtPath<WorkflowStartOptionsWithAttributes, Path>
	): WorkflowVersionWith<Path, Input, Output, Context, TEvents> {
		return new WorkflowVersionImpl(
			this.name,
			this.versionId,
			this.params,
			this.optionsBuilder.with(path, value)
		) as WorkflowVersionWith<Path, Input, Output, Context, TEvents>;
	}

	public async start(
		client: Client<Context>,
		...args: Input extends void ? [] : [Input]
	): Promise<WorkflowRunHandle<Output, Context, TEvents>> {
		return this.startWithOptions(client, this.optionsBuilder.build(), ...args);
	}

	private async startWithOptions(
		client: Client<Context>,
		{ attributes, ...startOptions }: WorkflowStartOptionsWithAttributes,
		...args: Input extends void ? [] : [Input]
	): Promise<WorkflowRunHandle<Output, Context, TEvents>> {
		let input = args[0];
		const { hasher: clientHasher, codec: clientCodec } = client[INTERNAL];

		const createInputCodec = this[INTERNAL].codec?.input;
		if (createInputCodec !== undefined && isCreateEncryptingCodec(createInputCodec) && clientHasher === undefined) {
			throw new ClientHasherMissingError({ type: "workflow", name: this.name, versionId: this.versionId });
		}

		const definitionCodec = instantiateWorkflowDefinitionCodec(this[INTERNAL].codec, client.logger);
		const { codec, clientCodecApplied, definitionInputCodecApplied } = resolveWorkflowInputCodec({
			definitionCodec: definitionCodec?.input,
			clientCodec,
			policy: startOptions.clientCodecPolicy,
		});
		const schema = this.params.schema?.input;
		if (schema) {
			const schemaValidation = schema["~standard"].validate(input);
			const schemaValidationResult = schemaValidation instanceof Promise ? await schemaValidation : schemaValidation;
			if (schemaValidationResult.issues) {
				client.logger.error("Invalid workflow data", {
					"aiki.issues": summarizeSchemaIssues(schemaValidationResult.issues),
				});
				throw new SchemaValidationError("Invalid workflow data", schemaValidationResult.issues);
			}
			input = schemaValidationResult.value;
		}

		const { inputHash, clientHasherApplied } = await hashWorkflowRunInput(clientHasher, input);
		const { id } = await client.api.workflowRun.createV1({
			name: this.name,
			versionId: this.versionId,
			input: await codec.encode(input),
			inputHash,
			clientHasherApplied,
			clientCodecApplied,
			definitionInputCodecApplied,
			...(attributes !== undefined ? { attributes: toAttributeEntries(attributes) } : {}),
			options: startOptions,
		});

		client.logger.debug("Created workflow", {
			"aiki.workflowName": this.name,
			"aiki.workflowVersionId": this.versionId,
			"aiki.workflowRunId": id,
		});

		return workflowRunHandle(client, id as WorkflowRunId, {
			eventsDefinition: this[INTERNAL].eventsDefinition,
			definitionCodec,
		});
	}

	public async startAsChild<ParentEvents extends EventsDefinition>(
		parentRun: WorkflowRun<Context, ParentEvents>,
		...args: Input extends void ? [] : [Input]
	): Promise<ChildWorkflowRunHandle<Output, Context, TEvents>> {
		return parentRun[INTERNAL].handle[INTERNAL].executeIfAllowed(() =>
			this.startAsChildWithOptions(parentRun, this.optionsBuilder.build(), ...args)
		);
	}

	private async startAsChildWithOptions(
		parentRun: WorkflowRun<Context, EventsDefinition>,
		{ attributes, ...startOptions }: WorkflowStartOptionsWithAttributes,
		...args: Input extends void ? [] : [Input]
	): Promise<ChildWorkflowRunHandle<Output, Context, TEvents>> {
		const {
			logger: parentRunLogger,
			[INTERNAL]: { handle: parentRunHandle, hasher: parentRunHasher, replayManifest: parentRunReplayManifest },
		} = parentRun;
		const { client } = parentRunHandle[INTERNAL];

		const createInputCodec = this[INTERNAL].codec?.input;
		if (
			createInputCodec !== undefined &&
			isCreateEncryptingCodec(createInputCodec) &&
			client[INTERNAL].hasher === undefined
		) {
			throw new ClientHasherMissingError({ type: "workflow", name: this.name, versionId: this.versionId });
		}

		const inputRaw = args[0];
		const inputSchema = this.params.schema?.input;
		const inputSchemaValidationResult = inputSchema
			? validateWithSchema(parentRunHandle, inputSchema, inputRaw, parentRunLogger, "Invalid workflow data")
			: inputRaw;
		const input =
			inputSchemaValidationResult instanceof Promise ? await inputSchemaValidationResult : inputSchemaValidationResult;
		// we should use a parent hasher instead of the client to enforce consistency
		const inputHashResult = parentRunHasher(input);
		const inputHash = { value: inputHashResult instanceof Promise ? await inputHashResult : inputHashResult };
		const definitionCodec = instantiateWorkflowDefinitionCodec(this[INTERNAL].codec, parentRunLogger);

		const referenceId = startOptions.reference?.id;
		const address = getCompositeId<WorkflowRunAddress>({
			name: this.name,
			versionId: this.versionId,
			referenceId: referenceId ?? inputHash.value,
		});

		if (parentRunReplayManifest.hasUnconsumedEntries()) {
			const existingRunInfo = parentRunReplayManifest.consumeNextChildWorkflowRun(address);
			if (existingRunInfo) {
				let existingRun: WorkflowRunRecord;
				try {
					existingRun = (await client.api.workflowRun.getByIdV1({ id: existingRunInfo.id })).run as WorkflowRunRecord;
				} catch (err) {
					if (isRequestUnanswered(err)) {
						throw new WorkflowRunStateUnknownError(parentRun.id, err);
					}
					throw err;
				}

				const logger = parentRunLogger.child({
					"aiki.childWorkflowName": existingRun.name,
					"aiki.childWorkflowVersionId": existingRun.versionId,
					"aiki.childWorkflowRunId": existingRun.id,
				});

				return childWorkflowRunHandle(client, existingRun, parentRunHandle, logger, {
					eventsDefinition: this[INTERNAL].eventsDefinition,
					definitionCodec,
				});
			}

			await this.throwNonDeterminismError(
				parentRunHandle,
				inputHash.value,
				referenceId,
				parentRunReplayManifest,
				parentRunLogger
			);
		}

		// Below the replay block on purpose: a replayed start creates nothing, so codec resolve
		// and the clientCodecPolicy refusal only apply when we would create a new child.
		if (parentRunHandle.run.clientCodecApplied && startOptions.clientCodecPolicy === "skip") {
			const err = new ChildWorkflowRunClientCodecSkippedError(parentRun.id, this.name, this.versionId);
			return this.failRun(parentRunHandle, { attempts: parentRunHandle.run.attempts, err }, parentRunLogger);
		}

		const { codec, clientCodecApplied, definitionInputCodecApplied } = resolveWorkflowInputCodec({
			definitionCodec: definitionCodec?.input,
			clientCodec: client[INTERNAL].codec,
			policy: startOptions.clientCodecPolicy,
		});
		const encodedInput = await codec.encode(input);

		let newRun: WorkflowRunRecord;
		try {
			const response = await client.api.workflowRun.createV1({
				name: this.name,
				versionId: this.versionId,
				input: encodedInput,
				inputHash,
				clientHasherApplied: parentRunHandle.run.clientHasherApplied,
				clientCodecApplied,
				definitionInputCodecApplied,
				parent: {
					workflowRunId: parentRun.id,
					expectedRevision: parentRunHandle.run.revision,
					sequence: parentRunHandle[INTERNAL].nextSequence(),
				},
				...(attributes !== undefined ? { attributes: toAttributeEntries(attributes) } : {}),
				options: {
					...startOptions,
					pool: startOptions.pool ?? parentRun.options.pool,
					priority: startOptions.priority ?? parentRun.options.priority,
				},
			});
			newRun = (await client.api.workflowRun.getByIdV1({ id: response.id })).run as WorkflowRunRecord;
		} catch (err) {
			if (isWorkflowRunRevisionConflictError(err)) {
				throw new WorkflowRunRevisionConflictError(parentRun.id);
			}
			if (isAttributesRejectedError(err)) {
				throw new AttributesRejectedError(this.name, this.versionId, err);
			}
			if (isRequestUnanswered(err)) {
				throw new WorkflowRunStateUnknownError(parentRun.id, err);
			}
			throw err;
		}

		const logger = parentRunLogger.child({
			"aiki.childWorkflowName": newRun.name,
			"aiki.childWorkflowVersionId": newRun.versionId,
			"aiki.childWorkflowRunId": newRun.id,
		});

		logger.debug("Created child workflow");

		return childWorkflowRunHandle(client, newRun, parentRunHandle, logger, {
			eventsDefinition: this[INTERNAL].eventsDefinition,
			definitionCodec,
		});
	}

	private async throwNonDeterminismError(
		parentRunHandle: WorkflowRunHandle<unknown, Context, EventsDefinition>,
		inputHash: string,
		referenceId: string | undefined,
		parentRunReplayManifest: ReplayManifest,
		parentRunLogger: Logger
	): Promise<never> {
		const unconsumedEntries = asNonEmptyArray(parentRunReplayManifest.getUnconsumedEntries());

		const logMeta: Record<string, unknown> = {
			"aiki.workflowName": this.name,
			"aiki.inputHash": inputHash,
			"aiki.unconsumedManifestEntries": unconsumedEntries,
		};
		if (referenceId !== undefined) {
			logMeta["aiki.referenceId"] = referenceId;
		}
		parentRunLogger.error("Replay divergence", logMeta);

		const call: ReplayableCall = {
			type: "child_workflow",
			name: this.name,
			versionId: this.versionId,
			inputHash,
		};
		if (referenceId !== undefined) {
			call.referenceId = referenceId;
		}
		const err = new NonDeterminismError(
			parentRunHandle.run.id as WorkflowRunId,
			parentRunHandle.run.attempts,
			describeDivergence(call, unconsumedEntries)
		);
		await parentRunHandle[INTERNAL].transitionStateOptimistic({
			status: "failed",
			cause: "self",
			error: createSerializableError(err),
		});
		throw err;
	}

	public async getHandleById(
		client: Client<Context>,
		runId: string
	): Promise<WorkflowRunHandle<Output, Context, TEvents>> {
		const { run } = await client.api.workflowRun.getByIdV1({
			id: runId,
			workflow: { name: this.name, versionId: this.versionId },
		});
		return workflowRunHandle(client, run as WorkflowRunRecord, {
			eventsDefinition: this[INTERNAL].eventsDefinition,
			definitionCodec: instantiateWorkflowDefinitionCodec(this[INTERNAL].codec, client.logger),
		});
	}

	public async getHandleByReferenceId(
		client: Client<Context>,
		referenceId: string
	): Promise<WorkflowRunHandle<Output, Context, TEvents>> {
		const { run } = await client.api.workflowRun.getByReferenceIdV1({
			name: this.name,
			versionId: this.versionId,
			referenceId,
		});

		return workflowRunHandle(client, run as WorkflowRunRecord, {
			eventsDefinition: this[INTERNAL].eventsDefinition,
			definitionCodec: instantiateWorkflowDefinitionCodec(this[INTERNAL].codec, client.logger),
		});
	}

	private async handler(run: Omit<WorkflowRun<Context, TEvents>, "context">, input: Input): Promise<void> {
		const { logger } = run;
		const { handle } = run[INTERNAL];
		const { assertExecutionAllowed, client, definitionCodec, transitionStateOptimistic } = handle[INTERNAL];

		assertExecutionAllowed();

		const retryStrategy = run.options.retry ?? this.params.retry ?? { type: "never" };

		logger.debug("Starting workflow");
		await transitionStateOptimistic({ status: "running" });

		const output = await this.tryExecuteWorkflow(input, run, retryStrategy);

		let jsonOutput: unknown;
		try {
			jsonOutput = output !== undefined ? JSON.parse(JSON.stringify(output)) : output;
		} catch (err) {
			return this.failRun(handle, { attempts: handle.run.attempts, err }, logger);
		}

		const outputCodec = composeCodecs(
			definitionCodec?.output,
			resolveAppliedClientCodec(client, {
				runId: handle.run.id as WorkflowRunId,
				clientCodecApplied: handle.run.clientCodecApplied,
			})
		);

		await transitionStateOptimistic({
			status: "completed",
			output: await outputCodec.encode(jsonOutput),
			definitionOutputCodecApplied: definitionCodec?.output !== undefined,
		});
		logger.debug("Workflow complete");
	}

	private async tryExecuteWorkflow(
		input: Input,
		run: Omit<WorkflowRun<Context, TEvents>, "context">,
		retryStrategy: RetryStrategy
	): Promise<Output> {
		const {
			logger,
			[INTERNAL]: { handle, createContext },
		} = run;

		while (true) {
			try {
				const context = createContext();
				const outputRaw = await this.params.handler(
					{
						...run,
						context: context instanceof Promise ? await context : context,
					},
					input
				);

				// The handler may have caught the error that ended the execution and carried on.
				handle[INTERNAL].assertExecutionAllowed();

				const outputSchema = this.params.schema?.output;
				const outputSchemaValidationResult = outputSchema
					? validateWithSchema(handle, outputSchema, outputRaw, logger, "Invalid workflow data")
					: (outputRaw as Output);
				const output =
					outputSchemaValidationResult instanceof Promise
						? await outputSchemaValidationResult
						: outputSchemaValidationResult;
				return output;
			} catch (err) {
				if (isControlFlowError(err)) {
					throw err;
				}

				// The handler may have caught the error that ended the execution and thrown another.
				handle[INTERNAL].assertExecutionAllowed();

				const attempts = handle.run.attempts;
				const retryParams = getRetryParams(attempts, retryStrategy);

				if (!retryParams.retriesLeft) {
					return this.failRun(handle, { attempts, err }, logger);
				}

				const awaitingRetryState = this.createAwaitingRetryState(err, retryParams.delayMs);
				try {
					await handle[INTERNAL].transitionStateOptimistic(awaitingRetryState);
				} catch (retryErr) {
					if (!isRequestInvalid(retryErr)) {
						throw retryErr;
					}
					logger.error("Workflow retry rejected, failing the run", {
						"aiki.attempts": attempts,
						"aiki.nextAttemptInMs": retryParams.delayMs,
						err: retryErr,
					});
					return this.failRun(handle, { attempts, err }, logger);
				}

				const logMeta: Record<string, unknown> = {};
				for (const [key, value] of Object.entries(awaitingRetryState)) {
					logMeta[`aiki.${key}`] = value;
				}
				logger.info("Workflow awaiting retry", {
					"aiki.attempts": attempts,
					...logMeta,
				});

				// TODO: if delay is small enough, it might be more profitable to wait inline
				// An inline-wait should not reload workflow state or transition to awaiting retry
				// If the workflow failed
				throw new WorkflowRunSuspendedError(run.id);
			}
		}
	}

	private async failRun(
		handle: WorkflowRunHandle<unknown, Context, EventsDefinition>,
		{ attempts, err }: { attempts: number; err: unknown },
		logger: Logger
	): Promise<never> {
		const failedState = this.createFailedState(err);
		await handle[INTERNAL].transitionStateOptimistic(failedState);

		const logMeta: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(failedState)) {
			logMeta[`aiki.${key}`] = value;
		}
		logger.error("Workflow failed", {
			"aiki.attempts": attempts,
			...logMeta,
		});
		throw new WorkflowRunFailedError(handle.run.id as WorkflowRunId, attempts);
	}

	private createFailedState(err: unknown): WorkflowRunStateFailed {
		if (err instanceof TaskFailedError) {
			return {
				status: "failed",
				cause: "task",
				taskId: err.taskId,
			};
		}

		return {
			status: "failed",
			cause: "self",
			error: createSerializableError(err),
		};
	}

	private createAwaitingRetryState(err: unknown, nextAttemptInMs: number): WorkflowRunStateAwaitingRetryRequest {
		if (err instanceof TaskFailedError) {
			return {
				status: "awaiting_retry",
				cause: "task",
				nextAttemptInMs,
				taskId: err.taskId,
			};
		}

		return {
			status: "awaiting_retry",
			cause: "self",
			nextAttemptInMs,
			error: createSerializableError(err),
		};
	}
}

function toAttributeEntries(attributes: AttributeGroupEntries | AttributeGroupEntries[]): AttributeEntry[] {
	const groups = Array.isArray(attributes) ? attributes : [attributes];
	return groups.flatMap((group) => group[INTERNAL].entries);
}

function isAttributesRejectedError(err: unknown): boolean {
	return err != null && typeof err === "object" && "code" in err && err.code === "ATTRIBUTES_REJECTED";
}
