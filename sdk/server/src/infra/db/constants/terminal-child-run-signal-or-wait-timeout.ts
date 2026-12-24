export const TERMINAL_CHILD_RUN_SIGNAL_OR_WAIT_TIMEOUT_TYPES = ["terminal_child_run_signal", "timeout"] as const;
export type TerminalChildRunSignalOrWaitTimeoutType = (typeof TERMINAL_CHILD_RUN_SIGNAL_OR_WAIT_TIMEOUT_TYPES)[number];
