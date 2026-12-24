export const EVENT_OR_WAIT_TIMEOUT_TYPES = ["event", "timeout"] as const;
export type EventOrWaitTimeoutType = (typeof EVENT_OR_WAIT_TIMEOUT_TYPES)[number];
