export interface WorkflowExecutionConfig {
	/**
	 * How often the worker or endpoint executing a run refreshes its claim on it. If the claim stops being
	 * refreshed, for example because the process crashed, it expires and another worker or endpoint picks up the run.
	 */
	claimRefreshIntervalMs: number;
	/**
	 * Task retry delays up to this long are waited out in memory, and the failed attempt is not recorded.
	 * A longer delay is recorded, and the run is suspended until the task is due. Set `0` to record every
	 * retry delay.
	 */
	maxInlineWaitMs: number;
}
