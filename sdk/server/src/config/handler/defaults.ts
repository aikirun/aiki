import type { ServerHandlerConfig } from "./schema";

export const defaultServerHandlerConfig: ServerHandlerConfig = {
	imminentRuns: {
		lookaheadWindowMs: 30_000,
		overshootMs: 30,
	},
	awaitingFix: {
		recheckBackoff: {
			baseDelayMs: 60_000,
			maxDelayMs: 900_000,
		},
	},
};
