import type { SqliteClient } from "@aikirun/lib/db/sqlite";

import { createSqliteHandle, type SqliteDb } from "./provider";
import { createAttributeDefinitionRepository } from "./repository/attribute-definition-repository";
import { createEventOrWaitTimeoutRepository } from "./repository/event-or-wait-timeout-repository";
import { createScheduleRepository } from "./repository/schedule-repository";
import { createScheduleStateTransitionRepository } from "./repository/schedule-state-transition-repository";
import { createSleepRepository } from "./repository/sleep-repository";
import { createTaskRepository } from "./repository/task-repository";
import { createTerminalChildRunSignalOrWaitTimeoutRepository } from "./repository/terminal-child-run-signal-or-wait-timeout-repository";
import { createWorkflowRepository } from "./repository/workflow-repository";
import { createWorkflowRunAttributeRepository } from "./repository/workflow-run-attribute-repository";
import { createWorkflowRunOrTaskStateTransitionRepository } from "./repository/workflow-run-or-task-state-transition-repository";
import { createWorkflowRunOutboxRepository } from "./repository/workflow-run-outbox-repository";
import { createWorkflowRunRepository } from "./repository/workflow-run-repository";
import type { Repositories, TxRepositories } from "../types";

const createRepos = (db: SqliteDb): Omit<Repositories, "transaction"> => ({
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

export function createSqliteRepos(client: SqliteClient): Repositories {
	const db = createSqliteHandle(client);
	return {
		...createRepos(db),
		async transaction<T>(fn: (txRepos: TxRepositories) => Promise<T>): Promise<T> {
			const effects: Array<() => void> = [];
			const transaction = await client.transaction();
			let result: T;
			try {
				const txRepos = Object.assign(createRepos(createSqliteHandle(transaction)), {
					onCommit: (effect: () => void): void => {
						effects.push(effect);
					},
				}) as TxRepositories;
				result = await fn(txRepos);
				await transaction.commit();
			} catch (error) {
				await transaction.rollback();
				throw error;
			}
			for (const effect of effects) {
				effect();
			}
			return result;
		},
	};
}
