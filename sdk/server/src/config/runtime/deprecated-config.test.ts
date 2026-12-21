import { noopLogger } from "@aikirun/lib/logger";
import { describe, expect, test } from "vitest";

import { type ConfigDeprecation, migrateDeprecatedConfigKeys } from "./deprecated-config";

describe("migrateDeprecatedConfigKeys", () => {
	test("applies each deprecation to the overrides the previous one returned", () => {
		const setGracefulShutdownTimeout: ConfigDeprecation = (overrides) => ({
			...overrides,
			gracefulShutdownTimeoutMs: 10_000,
		});
		const setDueTimersPageSize: ConfigDeprecation = (overrides) => ({
			...overrides,
			daemons: { ...overrides.daemons, dueTimersConsumer: { pageSize: 50 } },
		});

		const migratedOverrides = migrateDeprecatedConfigKeys({
			overrides: {},
			deprecations: [setGracefulShutdownTimeout, setDueTimersPageSize],
			logger: noopLogger,
		});

		expect(migratedOverrides).toEqual({
			gracefulShutdownTimeoutMs: 10_000,
			daemons: { dueTimersConsumer: { pageSize: 50 } },
		});
	});
});
