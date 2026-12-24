import type { RequiredNonNullableProp } from "@aikirun/lib/object";
import { eq } from "drizzle-orm";

import type { EventOrWaitTimeoutRepository, EventOrWaitTimeoutRowInsert } from "../../types/event-or-wait-timeout";
import type { SqliteDb } from "../provider";
import { eventOrWaitTimeout } from "../schema";

export const createEventOrWaitTimeoutRepository = (db: SqliteDb): EventOrWaitTimeoutRepository => ({
	async insert(input: EventOrWaitTimeoutRowInsert | EventOrWaitTimeoutRowInsert[]): Promise<void> {
		const values = Array.isArray(input) ? input : [input];
		await db.insert(eventOrWaitTimeout).values(values);
	},

	async insertIfMissing(input: RequiredNonNullableProp<EventOrWaitTimeoutRowInsert, "referenceId">): Promise<boolean> {
		const inserted = await db
			.insert(eventOrWaitTimeout)
			.values(input)
			.onConflictDoNothing({
				target: [eventOrWaitTimeout.workflowRunId, eventOrWaitTimeout.name, eventOrWaitTimeout.referenceId],
			})
			.returning({ id: eventOrWaitTimeout.id });
		return inserted.length > 0;
	},

	async listByWorkflowRunId(workflowRunId) {
		// TODO: explore loading in chunks
		return db
			.select()
			.from(eventOrWaitTimeout)
			.where(eq(eventOrWaitTimeout.workflowRunId, workflowRunId))
			.orderBy(eventOrWaitTimeout.signalSequence, eventOrWaitTimeout.id)
			.limit(10_000);
	},
});
