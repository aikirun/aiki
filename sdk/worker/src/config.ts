import { asConfigProvider, type CreateConfigProvider, dynamicConfigProvider } from "@aikirun/lib/config";
import { type DeepPartial, merge } from "@aikirun/lib/object";
import { CLAIM_REFRESH_INTERVAL_MS } from "@aikirun/types/workflow";
import type { WorkflowExecutionConfig } from "@aikirun/workflow";

export interface WorkerConfig {
	/** How many runs the worker executes at once. */
	maxConcurrentWorkflowRuns: number;
	/** How long `stop()` waits for executing runs to finish. */
	gracefulShutdownTimeoutMs: number;
	workflowRun: WorkflowExecutionConfig;
}

export type WorkerConfigOverrides = DeepPartial<WorkerConfig>;

export const defaultWorkerConfig: WorkerConfig = {
	maxConcurrentWorkflowRuns: 1,
	gracefulShutdownTimeoutMs: 5_000,
	workflowRun: {
		claimRefreshIntervalMs: CLAIM_REFRESH_INTERVAL_MS,
		maxInlineWaitMs: 10,
	},
};

/**
 * Worker config fixed at start. Pass `overrides` to change any setting; omit them
 * for the defaults.
 */
export function staticWorkerConfigProvider(overrides?: WorkerConfigOverrides): CreateConfigProvider<WorkerConfig> {
	const config = merge(defaultWorkerConfig, overrides);
	return () => asConfigProvider(() => config);
}

/**
 * Worker config that reloads on a timer, letting an operator retune a running
 * worker without redeploying. The worker starts on defaults with `initial` overrides applied.
 * `refresh` returns overrides too, and each refresh applies them on top of `initial`,
 * so a setting that `refresh` stops returning goes back to its `initial` or default value.
 * Every refresh runs in the background, and a failed refresh keeps the current snapshot.
 */
export function dynamicWorkerConfigProvider(params: {
	initial?: WorkerConfigOverrides;
	refresh: () => WorkerConfigOverrides | Promise<WorkerConfigOverrides>;
	refreshIntervalMs: number;
}): CreateConfigProvider<WorkerConfig> {
	const initialConfig = merge(defaultWorkerConfig, params.initial);
	return dynamicConfigProvider({
		initial: initialConfig,
		refresh: params.refresh,
		applyOverrides: (overrides) => merge(initialConfig, overrides),
		refreshIntervalMs: params.refreshIntervalMs,
	});
}
