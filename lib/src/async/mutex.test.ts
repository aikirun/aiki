import { describe, expect, test } from "vitest";

import { createMutex } from "./mutex";

describe("createMutex", () => {
	test("acquire returns the release function without a promise whenever the mutex is free", () => {
		const mutex = createMutex();

		const firstAcquireResult = mutex.acquire();
		if (firstAcquireResult instanceof Promise) {
			throw new Error("Expected a new mutex to be free");
		}
		firstAcquireResult();

		expect(mutex.acquire()).not.toBeInstanceOf(Promise);
	});

	test("a caller that arrives right after a release waits behind the one already in line", async () => {
		const mutex = createMutex();
		const releaseFirst = await mutex.acquire();
		const secondAcquireResult = mutex.acquire();

		releaseFirst();
		const thirdAcquireResult = mutex.acquire();
		expect(thirdAcquireResult).toBeInstanceOf(Promise);

		(await secondAcquireResult)();
		(await thirdAcquireResult)();
	});

	test("acquire waits until the holder releases", async () => {
		const mutex = createMutex();
		const releaseFirst = await mutex.acquire();

		let secondAcquired = false;
		const secondHold = (async () => {
			const releaseSecond = await mutex.acquire();
			secondAcquired = true;
			releaseSecond();
		})();

		await Promise.resolve();
		expect(secondAcquired).toBe(false);

		releaseFirst();
		await secondHold;
		expect(secondAcquired).toBe(true);
	});

	test("holders are served in the order they acquired", async () => {
		const mutex = createMutex();
		const order: string[] = [];

		await Promise.all(
			["first", "second", "third"].map((label) =>
				mutex.runExclusive(async () => {
					order.push(`${label}:start`);
					await Promise.resolve();
					order.push(`${label}:end`);
				})
			)
		);

		expect(order).toEqual(["first:start", "first:end", "second:start", "second:end", "third:start", "third:end"]);
	});

	test("runExclusive releases when fn rejects", async () => {
		const mutex = createMutex();

		await expect(
			mutex.runExclusive(async () => {
				throw new Error("boom");
			})
		).rejects.toThrow("boom");

		const release = await mutex.acquire();
		release();
	});

	test("releasing twice does not let two holders in", async () => {
		const mutex = createMutex();
		const release = await mutex.acquire();

		const secondAcquireResult = mutex.acquire();
		let thirdAcquired = false;
		const thirdHold = (async () => {
			const releaseThird = await mutex.acquire();
			thirdAcquired = true;
			return releaseThird;
		})();

		release();
		release();
		const releaseSecond = await secondAcquireResult;
		await Promise.resolve();
		expect(thirdAcquired).toBe(false);

		releaseSecond();
		(await thirdHold)();
	});
});
