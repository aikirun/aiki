import type { DurationObject } from "@aikirun/lib/duration";

import type { OpaquePayload } from "../../payload";

export type EventName = string & { _brand: "event_name" };

export interface EventInfo {
	type: "event";
	data?: OpaquePayload;
	clientCodecApplied: boolean;
	sentAt: number;
	reference?: EventReference;
}

export interface EventWaitTimeout {
	type: "timeout";
	timedOutAt: number;
}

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
