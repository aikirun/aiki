import type { RequiredNonNullableProp } from "@aikirun/lib/object";
import { eq } from "drizzle-orm";

import type { PgDb } from "../provider";
import { eventOrWaitTimeout } from "../schema";

export type EventOrWaitTimeoutRow = typeof eventOrWaitTimeout.$inferSelect;
export type EventOrWaitTimeoutRowInsert = typeof eventOrWaitTimeout.$inferInsert;

export const createEventOrWaitTimeoutRepository = (db: PgDb) => ({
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

	async listByWorkflowRunId(workflowRunId: string): Promise<EventOrWaitTimeoutRow[]> {
		// TODO: explore loading in chunks
		return db
			.select()
			.from(eventOrWaitTimeout)
			.where(eq(eventOrWaitTimeout.workflowRunId, workflowRunId))
			.orderBy(eventOrWaitTimeout.signalSequence, eventOrWaitTimeout.id)
			.limit(10_000);
	},
});

export type EventOrWaitTimeoutRepository = ReturnType<typeof createEventOrWaitTimeoutRepository>;
