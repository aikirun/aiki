import type { DurationObject } from "@aikirun/lib/duration";

import type { OpaquePayload } from "../../payload";

export type EventName = string & { _brand: "event_name" };

export const EVENT_WAIT_STATUSES = ["received", "timeout"] as const;
export type EventWaitStatus = (typeof EVENT_WAIT_STATUSES)[number];

interface EventWaitBase {
	status: EventWaitStatus;
}

export interface EventWaitReceipt extends EventWaitBase {
	status: "received";
	data?: OpaquePayload;
	clientCodecApplied: boolean;
	sentAt: number;
	reference?: EventReference;
}

export interface EventWaitTimeout extends EventWaitBase {
	status: "timeout";
	timedOutAt: number;
}

export type EventWait = EventWaitReceipt | EventWaitTimeout;

export interface EventReceiveOptions<Timed extends boolean> {
	timeout?: Timed extends true ? DurationObject : never;
}

export type EventReceiveResult<Data, Timed extends boolean> = Timed extends false
	? { data: Data; sentAt: number }
	: { timeout: false; data: Data; sentAt: number } | { timeout: true; timedOutAt: number };

export interface EventSendOptions {
	reference?: EventReference;
}

export interface EventMulticastResult {
	sentIds: string[];
	failedIds: string[];
}

export interface EventReference {
	id: string;
}
