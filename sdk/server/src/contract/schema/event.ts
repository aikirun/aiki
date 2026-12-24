import { type } from "arktype";

import { opaquePayloadSchema } from "./payload";

export const eventInfoSchema = type({
	type: "'event'",
	"data?": opaquePayloadSchema,
	clientCodecApplied: "boolean",
	sentAt: "number > 0",
	"reference?": type({
		id: "string > 0",
	}).or("undefined"),
});

export const eventWaitTimeoutSchema = type({
	type: "'timeout'",
	timedOutAt: "number > 0",
});
