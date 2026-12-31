import { type Logger, noopLogger } from "@aikirun/lib/logger";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, test, vi } from "vitest";

import { withoutDbQueryParams } from "./without-db-query-params";

const QUERY = 'insert into "workflow_run" ("id", "input") values ($1, $2)';
const INPUT_PARAM = '{"email":"jane.doe@example.com"}';

describe("withoutDbQueryParams", () => {
	test("logs a failed query without its params at every level", () => {
		const loggedErrors: Error[] = [];
		const recordError = (_message: string, metadata?: Record<string, unknown>) => {
			const err = metadata?.err;
			if (err instanceof Error) {
				loggedErrors.push(err);
			}
		};
		const logger: Logger = {
			trace: recordError,
			debug: recordError,
			info: recordError,
			warn: recordError,
			error: recordError,
			child: () => logger,
		};
		const cause = new Error("deadlock detected");
		const queryError = new DrizzleQueryError(QUERY, ["run-1", INPUT_PARAM], cause);

		const queryLogger = withoutDbQueryParams(logger);
		queryLogger.trace("Query failed", { err: queryError });
		queryLogger.debug("Query failed", { err: queryError });
		queryLogger.info("Query failed", { err: queryError });
		queryLogger.warn("Query failed", { err: queryError });
		queryLogger.error("Query failed", { err: queryError });

		const loggedError = { message: `Failed query: ${QUERY}`, cause };
		expect(loggedErrors.map(({ message, cause }) => ({ message, cause }))).toEqual([
			loggedError,
			loggedError,
			loggedError,
			loggedError,
			loggedError,
		]);
		expect(loggedErrors.map((err) => err.stack?.includes(INPUT_PARAM))).toEqual([false, false, false, false, false]);
	});

	test("leaves the other metadata as it was", () => {
		const logger = { ...noopLogger, error: vi.fn() };
		const queryError = new DrizzleQueryError(QUERY, ["run-1", INPUT_PARAM]);

		withoutDbQueryParams(logger).error("Query failed", { err: queryError, "aiki.runId": "run-1" });

		expect(logger.error.mock.calls).toEqual([
			["Query failed", { err: expect.objectContaining({ message: `Failed query: ${QUERY}` }), "aiki.runId": "run-1" }],
		]);
	});

	test("logs a failed query without its params through a child logger", () => {
		const childLogger = { ...noopLogger, error: vi.fn() };
		const logger: Logger = { ...noopLogger, child: () => childLogger };
		const queryError = new DrizzleQueryError(QUERY, ["run-1", INPUT_PARAM]);

		withoutDbQueryParams(logger)
			.child({ "aiki.component": "server-handler" })
			.error("Query failed", { err: queryError });

		expect(childLogger.error.mock.calls).toEqual([
			["Query failed", { err: expect.objectContaining({ message: `Failed query: ${QUERY}` }) }],
		]);
	});
});
