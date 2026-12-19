import type { CacheContext } from "@aikirun/types/infra/cache";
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
		const cache = redisCache(redis)({ keyPrefix: "api_key:" } as CacheContext);

		await cache.invalidate(["hash-a", "hash-b"]);

		expect(deletedKeyCalls).toEqual([["api_key:hash-a"], ["api_key:hash-b"]]);
	});
});
