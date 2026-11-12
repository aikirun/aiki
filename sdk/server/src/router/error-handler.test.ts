import type { PublicRequestContext } from "@aikirun/lib/context";
import { NotFoundError } from "@aikirun/lib/error";
import { type Logger, noopLogger } from "@aikirun/lib/logger";
import type { Database } from "@aikirun/types/infra/db";
import type { NamespaceId } from "@aikirun/types/namespace";
import type { OrganizationId } from "@aikirun/types/organization";
import { ORPCError, ValidationError } from "@orpc/server";
import { describe, expect, test, vi } from "vitest";

import { handleError } from "./error-handler";
import { createHandler } from "../handler";
import { createNamespaceAuthedClient } from "../testing/client";

function createContext(logger = noopLogger): PublicRequestContext {
	return {
		type: "request",
		requestType: "public",
		traceId: "trace-1",
		spanId: "span-1",
		logger,
		headers: new Headers(),
		method: "POST",
		url: "http://localhost/api/test",
	};
}

describe("handleError", () => {
	test("re-throws an input validation error as BAD_REQUEST with problems, without logging", () => {
		const logger = { ...noopLogger, error: vi.fn() };
		const cause = new ValidationError({ message: "bad input", issues: [{ message: "name is required" }] });
		const err = new ORPCError("BAD_REQUEST", { message: "Input validation failed", status: 400, cause });

		expect(() => handleError(createContext(logger), err)).toThrow("Input validation failed: name is required");
		expect(logger.error.mock.calls).toEqual([]);
	});

	test("a response that fails its output check answers 500 and logs each problem", async () => {
		const error = vi.fn();
		const logger: Logger = { ...noopLogger, error, child: () => logger };
		const handler = await createHandler({
			db: {} as Database,
			logger,
			iam: {
				api: () => () => ({
					organizationId: "" as OrganizationId,
					namespaceId: "ns-authenticated" as NamespaceId,
				}),
			},
		});
		const api = createNamespaceAuthedClient(handler);

		await expect(api.identity.getV1({})).rejects.toMatchObject({
			code: "INTERNAL_SERVER_ERROR",
			status: 500,
			message: "Output validation failed",
		});
		expect(error.mock.calls).toEqual([
			[
				"Request error occurred",
				{
					err: expect.any(ORPCError),
					"aiki.validationIssues": [expect.stringMatching(/^organizationId /)],
				},
			],
		]);
	});

	test("re-throws an Aiki error with status below 500 without logging", () => {
		const logger = { ...noopLogger, error: vi.fn() };
		const err = new NotFoundError("Workflow not found");

		expect(() => handleError(createContext(logger), err)).toThrow(ORPCError);
		expect(logger.error.mock.calls).toEqual([]);
	});

	test("logs an Aiki error with status 500 or above before re-throwing", () => {
		const logger = { ...noopLogger, error: vi.fn() };

		class ServerSideAikiError extends Error {
			readonly code = "INTERNAL_SERVER_ERROR";
			readonly status = 500;
		}
		const err = new ServerSideAikiError("something broke");

		expect(() => handleError(createContext(logger), err)).toThrow(ORPCError);
		expect(logger.error.mock.calls).toEqual([["Request error occurred", { err }]]);
	});

	test("logs an unknown error and re-throws it unchanged", () => {
		const logger = { ...noopLogger, error: vi.fn() };
		const err = new Error("unexpected");

		expect(() => handleError(createContext(logger), err)).toThrow(err);
		expect(logger.error.mock.calls).toEqual([["Request error occurred", { err }]]);
	});
});
