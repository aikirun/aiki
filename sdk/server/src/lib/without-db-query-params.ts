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
		if (!(value instanceof Error)) {
			continue;
		}
		const hiddenError = hideQueryParamsInError(value);
		if (hiddenError !== value) {
			hiddenMetadata ??= { ...metadata };
			hiddenMetadata[key] = hiddenError;
		}
	}
	return hiddenMetadata ?? metadata;
}

/** Returns the error itself when its cause chain holds no failed query. A library can wrap a failed query in an error of its own. */
function hideQueryParamsInError(err: Error): Error {
	const wrappingErrors = new Set<Error>();
	let current: unknown = err;
	while (current instanceof Error && !wrappingErrors.has(current)) {
		if (current instanceof DrizzleQueryError) {
			return Array.from(wrappingErrors).reduceRight<Error>(
				(cause, wrappingError) => copyWithCause(wrappingError, cause),
				copyWithoutParams(current)
			);
		}
		wrappingErrors.add(current);
		current = current.cause;
	}
	return err;
}

function copyWithCause(err: Error, cause: Error): Error {
	const descriptors = Object.getOwnPropertyDescriptors(err);
	descriptors.cause = {
		value: cause,
		writable: true,
		configurable: true,
		enumerable: descriptors.cause?.enumerable ?? false,
	};
	// In Node, `stack` is an accessor that only reads the error it was made on.
	if (err.stack !== undefined) {
		descriptors.stack = {
			value: err.stack,
			writable: true,
			configurable: true,
			enumerable: descriptors.stack?.enumerable ?? false,
		};
	}
	const copy: Error = Object.create(Object.getPrototypeOf(err), descriptors);
	return copy;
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
