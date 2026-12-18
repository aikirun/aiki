import { type } from "arktype";

export const sleepSchema = type({
	id: "string > 0",
	"durationMs?": "number.integer > 0",
}).and(
	type({
		status: "'sleeping'",
		wakeupAt: "number > 0",
	})
		.or({
			status: "'completed'",
			completedAt: "number > 0",
		})
		.or({
			status: "'cancelled'",
			cancelledAt: "number > 0",
		})
);
