import { noopLogger } from "@aikirun/lib/logger";
import type { Redis } from "ioredis";
import { describe, expect, test } from "vitest";

import { redisCache } from "./cache";

// A cluster rejects a multi-key command whose keys hash to different slots.
function fakeClusteredRedis() {
	const deletedKeyCalls: string[][] = [];
	const redis = {
		del: async (...keys: string[]) => {
			deletedKeyCalls.push(keys);
			if (keys.length > 1) {
				throw new Error("CROSSSLOT Keys in request don't hash to the same slot");
			}
			return keys.length;
		},
	} as unknown as Redis;
	return { redis, deletedKeyCalls };
}

describe("redisCache.invalidate", () => {
	test("removes each prefixed key on its own when given several keys", async () => {
		const { redis, deletedKeyCalls } = fakeClusteredRedis();
		const cache = redisCache(redis)({ keyPrefix: "api_key:", logger: noopLogger });

		await cache.invalidate(["hash-a", "hash-b"]);

		expect(deletedKeyCalls).toEqual([["api_key:hash-a"], ["api_key:hash-b"]]);
	});

	test("sends a large namespace in bounded batches, never more than the batch size in flight", async () => {
		let inFlight = 0;
		let maxInFlight = 0;
		const redis = {
			del: async (key: string) => {
				inFlight++;
				maxInFlight = Math.max(maxInFlight, inFlight);
				await new Promise((resolve) => setTimeout(resolve, 0));
				inFlight--;
				return 1;
			},
		} as unknown as Redis;
		const cache = redisCache(redis)({ keyPrefix: "api_key:", logger: noopLogger });
		const keys: [string, ...string[]] = ["hash-0", ...Array.from({ length: 499 }, (_, i) => `hash-${i + 1}`)];

		await cache.invalidate(keys);

		expect(maxInFlight).toBeLessThanOrEqual(50);
		expect(maxInFlight).toBeGreaterThan(1);
	});

	test("tries every key when some DELs fail, throws the first failure and logs the rest", async () => {
		const errors: unknown[] = [];
		const redis = {
			del: async (key: string) => {
				if (key !== "api_key:hash-b" && key !== "api_key:hash-c") {
					return 1;
				}
				throw new Error(`failed ${key}`);
			},
		} as unknown as Redis;
		const logger = {
			...noopLogger,
			error: (...args: [string, Record<string, unknown>?]) => errors.push(args[1]?.err),
		};
		const cache = redisCache(redis)({ keyPrefix: "api_key:", logger });

		await expect(cache.invalidate(["hash-a", "hash-b", "hash-c"])).rejects.toThrow("failed api_key:hash-b");

		expect(errors).toHaveLength(1);
		expect((errors[0] as Error).message).toBe("failed api_key:hash-c");
	});
});
