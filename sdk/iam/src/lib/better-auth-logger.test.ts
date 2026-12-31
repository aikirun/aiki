import { noopLogger } from "@aikirun/lib/logger";
import { describe, expect, test, vi } from "vitest";

import { betterAuthLogger } from "./better-auth-logger";

describe("betterAuthLogger", () => {
	test("logs an error passed after the message under err", () => {
		const logger = { ...noopLogger, error: vi.fn() };
		const failure = new Error("connection refused");

		betterAuthLogger(logger).log("error", "Better auth was unable to query your database.", failure);

		expect(logger.error.mock.calls).toEqual([["Better auth was unable to query your database.", { err: failure }]]);
	});

	test("logs an error passed as the message under err", () => {
		const logger = { ...noopLogger, error: vi.fn() };
		const failure = new Error("connection refused");

		betterAuthLogger(logger).log("error", failure);

		expect(logger.error.mock.calls).toEqual([["Better Auth error", { err: failure }]]);
	});

	test("logs the other values under aiki.details at the level Better Auth chose", () => {
		const logger = { ...noopLogger, warn: vi.fn() };

		betterAuthLogger(logger).log("warn", "OAuth provider not found", { providerId: "github" });

		expect(logger.warn.mock.calls).toEqual([
			["OAuth provider not found", { "aiki.details": [{ providerId: "github" }] }],
		]);
	});
});
