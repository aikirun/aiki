import type { AttributeDefinitionRepository } from "./attribute-definition";
import type { EventOrWaitTimeoutRepository } from "./event-or-wait-timeout";
import type { ScheduleRepository } from "./schedule";
import type { ScheduleStateTransitionRepository } from "./schedule-state-transition";
import type { SleepRepository } from "./sleep";
import type { TaskRepository } from "./task";
import type { TerminalChildRunSignalOrWaitTimeoutRepository } from "./terminal-child-run-signal-or-wait-timeout";
import type { WorkflowRepository } from "./workflow";
import type { WorkflowRunRepository } from "./workflow-run";
import type { WorkflowRunAttributeRepository } from "./workflow-run-attribute";
import type { WorkflowRunOrTaskStateTransitionRepository } from "./workflow-run-or-task-state-transition";
import type { WorkflowRunOutboxRepository } from "./workflow-run-outbox";

export interface Repositories {
	workflowRun: WorkflowRunRepository;
	task: TaskRepository;
	workflowRunOrTaskStateTransition: WorkflowRunOrTaskStateTransitionRepository;
	schedule: ScheduleRepository;
	scheduleStateTransition: ScheduleStateTransitionRepository;
	workflow: WorkflowRepository;
	sleep: SleepRepository;
	eventOrWaitTimeout: EventOrWaitTimeoutRepository;
	terminalChildRunSignalOrWaitTimeout: TerminalChildRunSignalOrWaitTimeoutRepository;
	workflowRunOutbox: WorkflowRunOutboxRepository;
	attributeDefinition: AttributeDefinitionRepository;
	workflowRunAttribute: WorkflowRunAttributeRepository;
	transaction<T>(fn: (txRepos: TxRepositories) => Promise<T>): Promise<T>;
}

declare const inTransaction: unique symbol;

export type TxRepositories = Omit<Repositories, "transaction"> & {
	readonly [inTransaction]: true;
	/**
	 * Runs `effect` after this transaction commits; a rollback drops it without
	 * running.
	 */
	onCommit(effect: () => void): void;
};
