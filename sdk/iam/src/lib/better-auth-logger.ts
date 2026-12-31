import type { Logger, LogLevel } from "@aikirun/lib/logger";

export interface BetterAuthLogger {
	log: (level: Exclude<LogLevel, "trace">, message: unknown, ...args: unknown[]) => void;
}

/** Better Auth sometimes passes an error, or a status number, where its message goes. */
export function betterAuthLogger(logger: Logger): BetterAuthLogger {
	return {
		log: (level, message, ...args) => {
			const values = typeof message === "string" ? args : [message, ...args];
			const metadata: Record<string, unknown> = {};
			const err = values.find((value) => value instanceof Error);
			if (err !== undefined) {
				metadata.err = err;
			}
			const details = values.filter((value) => value !== err);
			if (details.length > 0) {
				metadata["aiki.details"] = details;
			}
			logger[level](typeof message === "string" ? message : "Better Auth error", metadata);
		},
	};
}
