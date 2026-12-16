import { httpSubscriber } from "@aikirun/http";
import { createBinaryLatch, delay, settleWithin } from "@aikirun/lib/async";
import { isNonEmptyArray, type NonEmptyArray } from "@aikirun/lib/collection/array";
import { asConfigProvider, type ConfigProvider, type CreateConfigProvider } from "@aikirun/lib/config";
import type { Logger } from "@aikirun/lib/logger";
import {
	merge,
	type ObjectBuilder,
	objectOverrider,
	type PathFromObject,
	type TypeOfValueAtPath,
} from "@aikirun/lib/object";
import type { Client } from "@aikirun/types/client";
import type { CreateSubscriber, Subscriber, WorkflowRunMessage } from "@aikirun/types/infra/queue";
import type { WorkerId } from "@aikirun/types/worker";
import type { WorkflowMeta, WorkflowName, WorkflowVersionId } from "@aikirun/types/workflow";
import type { WorkflowRunId, WorkflowRunRecord } from "@aikirun/types/workflow/run";
import {
	type AnyWorkflowVersion,
	executeWorkflowRun,
	getSystemWorkflows,
	type WorkflowRegistry,
	type WorkflowVersion,
	workflowRegistry,
} from "@aikirun/workflow";
import { ulid } from "ulidx";

import { defaultWorkerConfig, type WorkerConfig, type WorkerConfigOverrides } from "./config";

/**
 * Creates an Aiki worker definition for executing workflows.
 *
 * Worker definitions are static and reusable. Call `start(client)` to begin
 * execution, which returns a handle for controlling the running worker.
 *
 * @param params - Worker configuration parameters
 * @returns Worker definition, call start(client) to begin execution
 *
 * @example
 * ```typescript
 * export const myWorker = worker({
 *   workflows: [orderWorkflowV1, paymentWorkflowV1],
 *   config: { maxConcurrentWorkflowRuns: 10 },
 * });
 *
 * const handle = myWorker.start(client);
 *
 * process.on("SIGINT", async () => {
 *   await handle.stop();
 * });
 * ```
 */
export function worker(params: WorkerParams): Worker {
	return new WorkerImpl(params);
}

export interface WorkerParams {
	/** The workflow versions this worker executes. */
	workflows: AnyWorkflowVersion[];
	/**
	 * How the worker finds runs to execute. Without one, it claims them from the server over HTTP.
	 * `@aikirun/memory` and `@aikirun/redis` ship one each, to pair with the server's publisher.
	 */
	subscriber?: CreateSubscriber;
	/**
	 * Changes to the worker's config. Pass only the settings you change, or a config provider,
	 * such as `dynamicWorkerConfigProvider`, to change them while the worker runs.
	 */
	config?: WorkerConfigOverrides | CreateConfigProvider<WorkerConfig>;
}

export interface WorkerStartOptions {
	/**
	 * The worker pools to execute runs from. Without it, the worker executes runs that have no pool.
	 */
	pools?: string[];
	/**
	 * Your own id for this worker.
	 */
	reference?: {
		id: string;
	};
}

export interface Worker {
	/** Sets one start option and returns a copy of {@link Worker}. The original is unchanged. */
	with<Path extends PathFromObject<WorkerStartOptions>>(
		path: Path,
		value: TypeOfValueAtPath<WorkerStartOptions, Path>
	): Worker;
	/** Starts the worker, which begins executing runs of its workflows. Returns a handle for interacting with it. */
	start: <Context>(client: Client<Context>) => WorkerHandle;
}

export interface WorkerHandle {
	/** An id generated for this worker when it starts. */
	id: WorkerId;
	/**
	 * Stops taking new runs and waits up to `gracefulShutdownTimeoutMs` for the runs being executed to finish.
	 */
	stop: () => Promise<void>;
}

class WorkerImpl implements Worker {
	private readonly startOptionsBuilder: ObjectBuilder<WorkerStartOptions>;

	constructor(
		private readonly params: WorkerParams,
		startOptionsBuilder?: ObjectBuilder<WorkerStartOptions>
	) {
		this.startOptionsBuilder = startOptionsBuilder ?? objectOverrider<WorkerStartOptions>({})();
	}

	public with<Path extends PathFromObject<WorkerStartOptions>>(
		path: Path,
		value: TypeOfValueAtPath<WorkerStartOptions, Path>
	): Worker {
		return new WorkerImpl(this.params, this.startOptionsBuilder.with(path, value));
	}

	public start<Context>(client: Client<Context>): WorkerHandle {
		return new WorkerHandleImpl(client, this.params, this.startOptionsBuilder.build());
	}
}

interface ActiveWorkflowRun {
	run: WorkflowRunRecord;
	executionPromise: Promise<void>;
}

class WorkerHandleImpl<Context> implements WorkerHandle {
	public readonly id: WorkerId;
	private readonly registry: WorkflowRegistry;
	private readonly logger: Logger;
	private readonly abortController: AbortController;
	private readonly configProvider: ConfigProvider<WorkerConfig>;
	private readonly primarySubscriber: Subscriber;
	private readonly backupSubscriber: Subscriber | undefined;
	private readonly subscriberLoopPromise: Promise<void>;
	private primarySubscriberFailedAttempts = 0;
	private primarySubscriberNextAttemptAt = 0;
	private backupSubscriberFailedAttempts = 0;
	private readonly availableCapacityLatch = createBinaryLatch();
	private readonly pendingWorkflowRunIds = new Set<string>();
	private readonly activeWorkflowRunsById = new Map<string, ActiveWorkflowRun>();
	private stopPromise: Promise<void> | undefined;

	constructor(
		private readonly client: Client<Context>,
		private readonly params: WorkerParams,
		private readonly startOptions: WorkerStartOptions
	) {
		this.id = ulid() as WorkerId;
		this.registry = workflowRegistry()
			.addMany("system", getSystemWorkflows(this.client.api))
			.addMany("user", this.params.workflows);
		const workflows = this.registry.getAll();
		const workflowsMeta: WorkflowMeta[] = workflows.map(({ source, workflow }) => ({
			source,
			name: workflow.name,
			versionId: workflow.versionId,
		}));
		if (!isNonEmptyArray(workflowsMeta)) {
			throw new Error("No workflow registered");
		}

		const reference = this.startOptions.reference;
		this.logger = this.client.logger.child({
			"aiki.component": "worker",
			"aiki.workerId": this.id,
			...(reference && { "aiki.workerReferenceId": reference.id }),
		});

		this.abortController = new AbortController();
		const signal = this.abortController.signal;

		const configParam = this.params.config;
		if (typeof configParam === "function") {
			this.configProvider = configParam({
				logger: this.logger.child({ "aiki.subComponent": "config-provider" }),
				signal,
			});
		} else {
			const config = merge(defaultWorkerConfig, configParam);
			this.configProvider = asConfigProvider(() => config);
		}

		const createPrimarySubscriber = this.params.subscriber ?? httpSubscriber();
		this.primarySubscriber = createPrimarySubscriber({
			api: this.client.api,
			workerId: this.id,
			workflows: workflowsMeta,
			pools: this.startOptions.pools,
			logger: this.logger.child({ "aiki.subComponent": "primary-subscriber" }),
			signal,
		});

		// Backup subscriber is only created if the user provided a custom subscriber.
		// When the custom subscriber is present, we know for sure that it is not httpSubscriber
		// because that pacakge is private
		if (this.params.subscriber) {
			const createBackupSubscriber = httpSubscriber();
			this.backupSubscriber = createBackupSubscriber({
				api: this.client.api,
				workerId: this.id,
				workflows: workflowsMeta,
				pools: this.startOptions.pools,
				logger: this.logger.child({ "aiki.subComponent": "backup-subscriber" }),
				signal,
			});
		}

		this.subscriberLoopPromise = this.subscriberLoop(signal).catch((err) => {
			if (!signal.aborted) {
				this.logger.error("Unexpected error", { err });
			}
		});
	}

	public stop(): Promise<void> {
		this.stopPromise ??= this._stop();
		return this.stopPromise;
	}

	private async _stop(): Promise<void> {
		this.logger.info("Worker stopping");

		this.abortController.abort();
		this.availableCapacityLatch.signal();

		await this.subscriberLoopPromise;

		const activeWorkflowRuns = Array.from(this.activeWorkflowRunsById.values());
		if (activeWorkflowRuns.length > 0) {
			const gracefulShutdownTimeoutMs = this.configProvider.config.gracefulShutdownTimeoutMs;
			if (gracefulShutdownTimeoutMs > 0) {
				await settleWithin(
					Promise.allSettled(activeWorkflowRuns.map((run) => run.executionPromise)),
					gracefulShutdownTimeoutMs
				);
			}

			const stillActiveRuns = Array.from(this.activeWorkflowRunsById.values());
			if (stillActiveRuns.length > 0) {
				const runIds = stillActiveRuns.map(({ run }) => run.id).join(", ");
				this.logger.warn("Worker stopped while some workflows were active", {
					"aiki.activeWorkflowRunIds": runIds,
				});
			}
		}

		this.pendingWorkflowRunIds.clear();
		this.activeWorkflowRunsById.clear();
	}

	private async subscriberLoop(signal: AbortSignal): Promise<void> {
		this.logger.info("Worker started", {
			"aiki.registeredWorkflows": this.params.workflows.map(({ name, versionId }) => `${name}:${versionId}`),
		});

		let activeSubscriber: Subscriber = this.primarySubscriber;
		let nextDelayMs = activeSubscriber.getNextDelay({ type: "no_work" });

		while (!signal.aborted) {
			if (nextDelayMs > 0) {
				await delay(nextDelayMs, { signal });
			}

			const maxConcurrentWorkflowRuns = this.configProvider.config.maxConcurrentWorkflowRuns;
			const availableCapacity =
				maxConcurrentWorkflowRuns - this.pendingWorkflowRunIds.size - this.activeWorkflowRunsById.size;
			if (availableCapacity <= 0) {
				await this.availableCapacityLatch.wait();
				nextDelayMs = 0;
				continue;
			}

			const nextBatchResponse = await this.fetchNextWorkflowRunBatch(availableCapacity, signal);
			if (!nextBatchResponse.success) {
				nextDelayMs = nextBatchResponse.retryDelayMs;
				continue;
			}

			activeSubscriber = nextBatchResponse.activeSubscriber;

			const workflowRunIdsToEnqueue: WorkflowRunId[] = [];
			for (const { data } of nextBatchResponse.batch) {
				const { id: workflowRunId } = data;
				if (!this.pendingWorkflowRunIds.has(workflowRunId) && !this.activeWorkflowRunsById.has(workflowRunId)) {
					this.pendingWorkflowRunIds.add(workflowRunId);
					workflowRunIdsToEnqueue.push(workflowRunId);
				}
			}

			if (!isNonEmptyArray(workflowRunIdsToEnqueue)) {
				nextDelayMs = activeSubscriber.getNextDelay({ type: "no_work" });
				continue;
			}

			this.enqueueWorkflowRunBatch(workflowRunIdsToEnqueue, activeSubscriber, signal);
			nextDelayMs = 0;
		}
	}

	private async fetchNextWorkflowRunBatch(
		size: number,
		signal: AbortSignal
	): Promise<
		| { success: true; batch: WorkflowRunMessage[]; activeSubscriber: Subscriber }
		| { success: false; retryDelayMs: number }
	> {
		if (Date.now() >= this.primarySubscriberNextAttemptAt) {
			try {
				const batch = await this.primarySubscriber.getReadyRuns(size);
				this.primarySubscriberFailedAttempts = 0;
				this.backupSubscriberFailedAttempts = 0;
				this.primarySubscriberNextAttemptAt = 0;
				return { success: true, batch, activeSubscriber: this.primarySubscriber };
			} catch (err) {
				if (signal.aborted) {
					return { success: false, retryDelayMs: 0 };
				}

				this.logger.error("Subscriber failed", {
					"aiki.subscriber": "primary",
					err,
				});

				this.primarySubscriberFailedAttempts++;
				const retryDelayMs = this.primarySubscriber.getNextDelay({
					type: "retry",
					attemptNumber: this.primarySubscriberFailedAttempts,
				});
				this.primarySubscriberNextAttemptAt = Date.now() + retryDelayMs;
			}
		}

		if (!this.backupSubscriber) {
			return {
				success: false,
				retryDelayMs: this.primarySubscriberNextAttemptAt - Date.now(),
			};
		}

		try {
			const batch = await this.backupSubscriber.getReadyRuns(size);
			this.backupSubscriberFailedAttempts = 0;
			return { success: true, batch, activeSubscriber: this.backupSubscriber };
		} catch (err) {
			if (signal.aborted) {
				return { success: false, retryDelayMs: 0 };
			}

			this.logger.error("Subscriber failed", {
				"aiki.subscriber": "backup",
				err,
			});

			this.backupSubscriberFailedAttempts++;

			return {
				success: false,
				retryDelayMs: this.backupSubscriber.getNextDelay({
					type: "retry",
					attemptNumber: this.backupSubscriberFailedAttempts,
				}),
			};
		}
	}

	private enqueueWorkflowRunBatch(
		workflowRunIds: NonEmptyArray<WorkflowRunId>,
		subscriber: Subscriber,
		signal: AbortSignal
	): void {
		const enqueue = async () => {
			for (const workflowRunId of workflowRunIds) {
				if (signal.aborted) {
					return;
				}

				// TODO: maybe load multiple workflows in one request
				let workflowRun: WorkflowRunRecord | undefined;
				try {
					const response = await this.client.api.workflowRun.getByIdV1({ id: workflowRunId });
					workflowRun = response.run;
				} catch (err) {
					this.logger.warn("Failed to fetch workflow run", {
						"aiki.workflowRunId": workflowRunId,
						err,
					});
					this.pendingWorkflowRunIds.delete(workflowRunId);
					this.availableCapacityLatch.signal();
					continue;
				}

				if (signal.aborted) {
					return;
				}

				const workflowVersion = this.registry.get(
					workflowRun.source,
					workflowRun.name as WorkflowName,
					workflowRun.versionId as WorkflowVersionId
				);
				if (!workflowVersion) {
					this.logger.warn("Workflow version not found", {
						"aiki.workflowName": workflowRun.name,
						"aiki.workflowVersionId": workflowRun.versionId,
						"aiki.workflowRunId": workflowRun.id,
					});
					this.pendingWorkflowRunIds.delete(workflowRunId);
					this.availableCapacityLatch.signal();
					continue;
				}

				this.pendingWorkflowRunIds.delete(workflowRunId);
				const workflowExecutionPromise = this.executeWorkflow(workflowRun, workflowVersion, subscriber, signal);
				this.activeWorkflowRunsById.set(workflowRun.id, {
					run: workflowRun,
					executionPromise: workflowExecutionPromise,
				});
			}
		};

		enqueue().catch((err) => {
			if (!signal.aborted) {
				this.logger.error("Error enqueuing workflow run batch", { err });
			}
		});
	}

	private async executeWorkflow(
		workflowRun: WorkflowRunRecord,
		workflowVersion: WorkflowVersion<unknown, unknown, unknown>,
		subscriber: Subscriber,
		signal: AbortSignal
	): Promise<void> {
		const workflowRunId = workflowRun.id as WorkflowRunId;

		const logger = this.logger.child({
			"aiki.workflowName": workflowRun.name,
			"aiki.workflowVersionId": workflowRun.versionId,
			"aiki.workflowRunId": workflowRunId,
		});

		const { heartbeat } = subscriber;

		try {
			const success = await executeWorkflowRun({
				client: this.client,
				workflowRun,
				workflowVersion,
				logger,
				configProvider: this.configProvider.scope("workflowRun"),
				heartbeat: heartbeat
					? { send: () => heartbeat.send(workflowRunId), intervalMs: heartbeat.intervalMs }
					: undefined,
				signal,
			});

			if (!signal.aborted && subscriber.acknowledge) {
				if (success) {
					try {
						await subscriber.acknowledge(workflowRunId);
					} catch (err) {
						if (!signal.aborted) {
							logger.error("Failed to acknowledge message, it may be reprocessed", {
								"aiki.errorType": "MESSAGE_ACK_FAILED",
								err,
							});
						}
					}
				} else {
					logger.debug("Message not acknowledged");
				}
			}
		} finally {
			this.activeWorkflowRunsById.delete(workflowRunId);
			this.availableCapacityLatch.signal();
		}
	}
}
