import type { Cache, CacheContext, CacheSetOptions, CreateCache } from "@aikirun/types/infra/cache";
import type { Redis } from "ioredis";

const INVALIDATE_BATCH_SIZE = 50;

export function redisCache(redis: Redis): CreateCache {
	return <V>({ keyPrefix }: CacheContext): Cache<V> => {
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
					// Send them in bounded batches so a namespace with thousands of keys does not flood the connection.
					for (let i = 0; i < keys.length; i += INVALIDATE_BATCH_SIZE) {
						const batch = keys.slice(i, i + INVALIDATE_BATCH_SIZE);
						await Promise.all(batch.map((key) => redis.del(getCacheKey(key))));
					}
				} else {
					await redis.del(getCacheKey(keys));
				}
			},
		};
	};
}
