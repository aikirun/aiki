export type SleepName = string & { _brand: "sleep_name" };

export const SLEEP_STATUSES = ["sleeping", "completed", "cancelled"] as const;
export type SleepStatus = (typeof SLEEP_STATUSES)[number];

interface SleepBase {
	id: string;
	status: SleepStatus;
	/**
	 * How long the workflow asked to sleep. Missing on a sleep the server recorded without it,
	 * until the workflow SDK records it when the run replays that sleep.
	 */
	durationMs?: number;
}

export interface SleepSleeping extends SleepBase {
	status: "sleeping";
	wakeupAt: number;
}

export interface SleepCompleted extends SleepBase {
	status: "completed";
	completedAt: number;
}

export interface SleepCancelled extends SleepBase {
	status: "cancelled";
	cancelledAt: number;
}

export type Sleep = SleepSleeping | SleepCompleted | SleepCancelled;

export interface SleepResult {
	cancelled: boolean;
}
