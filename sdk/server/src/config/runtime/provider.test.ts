import { createBinaryLatch } from "@aikirun/lib/async";
import { noopLogger } from "@aikirun/lib/logger";
import { describe, expect, test } from "vitest";

import type { ConfigDeprecation } from "./deprecated-config";
import {
	dynamicRuntimeConfigProvider,
	dynamicRuntimeConfigProviderWithDeprecations,
	staticRuntimeConfigProviderWithDeprecations,
} from "./provider";
import type { ServerRuntimeConfigOverrides } from "./schema";

const setGracefulShutdownTimeout: ConfigDeprecation = (overrides) => ({
	...overrides,
	gracefulShutdownTimeoutMs: 10_000,
});

describe("staticRuntimeConfigProviderWithDeprecations", () => {
	test("runs the deprecations on its overrides", () => {
		const provider = staticRuntimeConfigProviderWithDeprecations({
			overrides: { gracefulShutdownTimeoutMs: 20_000 },
			deprecations: [setGracefulShutdownTimeout],
		})({ logger: noopLogger, signal: AbortSignal.abort() });

		expect(provider.config.gracefulShutdownTimeoutMs).toBe(10_000);
	});
});

describe("dynamicRuntimeConfigProviderWithDeprecations", () => {
	test("runs the deprecations on initial", () => {
		const provider = dynamicRuntimeConfigProviderWithDeprecations({
			initial: { gracefulShutdownTimeoutMs: 20_000 },
			refresh: () => ({}),
			refreshIntervalMs: 60_000,
			deprecations: [setGracefulShutdownTimeout],
		})({ logger: noopLogger, signal: AbortSignal.abort() });

		expect(provider.config.gracefulShutdownTimeoutMs).toBe(10_000);
	});

	test("runs the deprecations on what refresh returns", async () => {
		const abortController = new AbortController();
		let refreshCount = 0;
		const refreshApplied = createBinaryLatch();

		const provider = dynamicRuntimeConfigProviderWithDeprecations({
			refresh: () => {
				// The loop calls refresh again only after it applied the previous result.
				refreshCount++;
				if (refreshCount >= 2) {
					refreshApplied.signal();
				}
				return { gracefulShutdownTimeoutMs: 30_000 };
			},
			refreshIntervalMs: 1,
			deprecations: [setGracefulShutdownTimeout],
		})({ logger: noopLogger, signal: abortController.signal });

		await refreshApplied.wait();
		expect(provider.config.gracefulShutdownTimeoutMs).toBe(10_000);

		abortController.abort();
	});
});

describe("dynamicRuntimeConfigProvider", () => {
	test("sets a config key back to its initial value once refresh stops returning it", async () => {
		const abortController = new AbortController();
		const refreshedOverrides: ServerRuntimeConfigOverrides[] = [{ gracefulShutdownTimeoutMs: 30_000 }, {}];
		let refreshCount = 0;
		const previousRefreshApplied = createBinaryLatch();
		const nextRefreshAllowed = createBinaryLatch();

		const provider = dynamicRuntimeConfigProvider({
			// Not the 5_000 default, so a refresh rebuilt from the defaults alone shows.
			initial: { gracefulShutdownTimeoutMs: 20_000 },
			refresh: async () => {
				// The loop calls refresh again only after it applied the previous result.
				if (refreshCount > 0) {
					previousRefreshApplied.signal();
					await nextRefreshAllowed.wait();
				}
				const overrides = refreshedOverrides[refreshCount] ?? {};
				refreshCount++;
				return overrides;
			},
			refreshIntervalMs: 1,
		})({ logger: noopLogger, signal: abortController.signal });

		await previousRefreshApplied.wait();
		expect(provider.config.gracefulShutdownTimeoutMs).toBe(30_000);

		nextRefreshAllowed.signal();
		await previousRefreshApplied.wait();
		expect(provider.config.gracefulShutdownTimeoutMs).toBe(20_000);

		abortController.abort();
		nextRefreshAllowed.signal();
	});
});
