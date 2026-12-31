import type { Logger } from "@aikirun/lib/logger";
import { DrizzleQueryError } from "drizzle-orm/errors";

/** Drizzle writes every param of a failed query into the error's message, and a param can hold a whole workflow input. */
export function withoutDbQueryParams(logger: Logger): Logger {
	return {
		trace: (message, metadata) => logger.trace(message, hideQueryParams(metadata)),
		debug: (message, metadata) => logger.debug(message, hideQueryParams(metadata)),
		info: (message, metadata) => logger.info(message, hideQueryParams(metadata)),
		warn: (message, metadata) => logger.warn(message, hideQueryParams(metadata)),
		error: (message, metadata) => logger.error(message, hideQueryParams(metadata)),
		child: (bindings) => withoutDbQueryParams(logger.child(bindings)),
	};
}

function hideQueryParams(metadata: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
	if (metadata === undefined) {
		return undefined;
	}

	let hiddenMetadata: Record<string, unknown> | undefined;
	for (const [key, value] of Object.entries(metadata)) {
		if (value instanceof DrizzleQueryError) {
			hiddenMetadata ??= { ...metadata };
			hiddenMetadata[key] = copyWithoutParams(value);
		}
	}
	return hiddenMetadata ?? metadata;
}

function copyWithoutParams(queryError: DrizzleQueryError): Error {
	const message = `Failed query: ${queryError.query}`;
	const copy = queryError.cause === undefined ? new Error(message) : new Error(message, { cause: queryError.cause });
	copy.name = queryError.name;
	if (queryError.stack !== undefined) {
		copy.stack = queryError.stack.replace(queryError.message, () => message);
	}
	return copy;
}
