import { runConcurrently } from "@aikirun/lib/async";
import type { Cache, CacheContext, CacheSetOptions, CreateCache } from "@aikirun/types/infra/cache";
import type { Redis } from "ioredis";

const INVALIDATE_CONCURRENCY = 50;

export function redisCache(redis: Redis): CreateCache {
	return <V>({ keyPrefix, logger }: CacheContext): Cache<V> => {
		const getCacheKey = (key: string) => (keyPrefix !== undefined ? `${keyPrefix}${key}` : key);

		return {
			async get(key: string): Promise<V | null> {
				const cached = await redis.get(getCacheKey(key));
				if (!cached) {
					return null;
				}
				return JSON.parse(cached) as V;
			},

			async set(key: string, value: V, setOptions?: CacheSetOptions): Promise<void> {
				const cacheKey = getCacheKey(key);
				const serialized = JSON.stringify(value);
				if (setOptions?.ttlSeconds !== undefined) {
					await redis.setex(cacheKey, setOptions.ttlSeconds, serialized);
				} else {
					await redis.set(cacheKey, serialized);
				}
			},

			async invalidate(keys): Promise<void> {
				if (Array.isArray(keys)) {
					// One DEL per key: a clustered Redis rejects a multi-key DEL whose keys live in different slots.
					// Send them a few at a time so a namespace with thousands of keys does not flood the connection.
					// Every key is tried; the first failure is thrown and the rest are logged.
					const failures: unknown[] = [];
					await runConcurrently(
						keys,
						async (key) => {
							await redis.del(getCacheKey(key));
						},
						{
							concurrency: INVALIDATE_CONCURRENCY,
							onError: (err) => {
								failures.push(err);
							},
						}
					);
					if (failures.length > 0) {
						for (const err of failures.slice(1)) {
							logger.error("Failed to invalidate cache key", { err });
						}
						throw failures[0];
					}
				} else {
					await redis.del(getCacheKey(keys));
				}
			},
		};
	};
}
