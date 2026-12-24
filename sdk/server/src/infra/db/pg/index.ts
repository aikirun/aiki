import { createPgHandle, type PgClient, type PgDb } from "./provider";
import { createAttributeDefinitionRepository } from "./repository/attribute-definition";
import { createEventOrWaitTimeoutRepository } from "./repository/event-or-wait-timeout";
import { createScheduleRepository } from "./repository/schedule";
import { createScheduleStateTransitionRepository } from "./repository/schedule-state-transition";
import { createSleepRepository } from "./repository/sleep";
import { createTaskRepository } from "./repository/task";
import { createTerminalChildRunSignalOrWaitTimeoutRepository } from "./repository/terminal-child-run-signal-or-wait-timeout";
import { createWorkflowRepository } from "./repository/workflow";
import { createWorkflowRunRepository } from "./repository/workflow-run";
import { createWorkflowRunAttributeRepository } from "./repository/workflow-run-attribute";
import { createWorkflowRunOrTaskStateTransitionRepository } from "./repository/workflow-run-or-task-state-transition";
import { createWorkflowRunOutboxRepository } from "./repository/workflow-run-outbox";
import type { Repositories, TxRepositories } from "../types";

const createRepos = (db: PgDb): Omit<Repositories, "transaction"> => ({
	workflowRun: createWorkflowRunRepository(db),
	task: createTaskRepository(db),
	workflowRunOrTaskStateTransition: createWorkflowRunOrTaskStateTransitionRepository(db),
	schedule: createScheduleRepository(db),
	scheduleStateTransition: createScheduleStateTransitionRepository(db),
	workflow: createWorkflowRepository(db),
	sleep: createSleepRepository(db),
	eventOrWaitTimeout: createEventOrWaitTimeoutRepository(db),
	terminalChildRunSignalOrWaitTimeout: createTerminalChildRunSignalOrWaitTimeoutRepository(db),
	workflowRunOutbox: createWorkflowRunOutboxRepository(db),
	attributeDefinition: createAttributeDefinitionRepository(db),
	workflowRunAttribute: createWorkflowRunAttributeRepository(db),
});

export function createPgRepos(client: PgClient): Repositories {
	const db = createPgHandle(client);
	return {
		...createRepos(db),
		async transaction<T>(fn: (txRepos: TxRepositories) => Promise<T>): Promise<T> {
			const effects: Array<() => void> = [];
			const result = await db.transaction(async (tx) => {
				const txRepos = Object.assign(createRepos(tx), {
					onCommit: (effect: () => void): void => {
						effects.push(effect);
					},
				}) as TxRepositories;
				return fn(txRepos);
			});
			for (const effect of effects) {
				effect();
			}
			return result;
		},
	};
}
