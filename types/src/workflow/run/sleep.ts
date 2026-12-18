export const SLEEP_STATUSES = ["sleeping", "completed", "cancelled"] as const;
export type SleepStatus = (typeof SLEEP_STATUSES)[number];

interface SleepBase {
	id: string;
	status: SleepStatus;
	durationMs: number;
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
