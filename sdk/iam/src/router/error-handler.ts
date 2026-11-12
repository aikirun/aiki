import type { RequestContextBase } from "@aikirun/lib/context";
import { asAikiError } from "@aikirun/lib/error";
import { ORPCError, ValidationError } from "@orpc/server";

export function handleError<T extends RequestContextBase>({ logger }: T, err: unknown): never {
	if (err instanceof ORPCError && err.code === "BAD_REQUEST" && err.cause instanceof ValidationError) {
		const problems = err.cause.issues.map((issue) => issue.message).join("; ");
		throw new ORPCError("BAD_REQUEST", { message: `Input validation failed: ${problems}`, status: 400 });
	}

	const aikiError = asAikiError(err);
	if (aikiError) {
		if (aikiError.status >= 500) {
			logger.error("Request error occurred", {
				err,
				...(aikiError.cause instanceof ValidationError
					? { "aiki.validationIssues": aikiError.cause.issues.map((issue) => issue.message) }
					: {}),
			});
		}
		throw new ORPCError(aikiError.code, { message: aikiError.message, status: aikiError.status });
	}

	logger.error("Request error occurred", { err });

	throw err;
}
