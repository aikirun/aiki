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

	test("tries every key when some DELs fail, throws the first failure and logs the rest", async () => {
		const hashBFailure = new Error("failed api_key:hash-b");
		const hashCFailure = new Error("failed api_key:hash-c");
		const redis = {
			del: async (key: string) => {
				if (key === "api_key:hash-b") {
					throw hashBFailure;
				}
				if (key === "api_key:hash-c") {
					throw hashCFailure;
				}
				return 1;
			},
		} as unknown as Redis;
		const errors: unknown[] = [];
		const logger = {
			...noopLogger,
			error: (...args: [string, Record<string, unknown>?]) => errors.push(args[1]?.err),
		};
		const cache = redisCache(redis)({ keyPrefix: "api_key:", logger });

		await expect(cache.invalidate(["hash-a", "hash-b", "hash-c"])).rejects.toBe(hashBFailure);

		expect(errors).toEqual([hashCFailure]);
	});
});
