import { noopLogger } from "@aikirun/lib/logger";
import { describe, expect, test } from "vitest";

import { hasher } from "./hasher";

const context = { logger: noopLogger };

describe("hasher", () => {
	const paymentsHasher = hasher({
		name: "payments",
		hash: async (input) => ({ value: `k1:${input}` }),
		for: async (hash) => (hash.startsWith("k1:") ? async (input) => `k1:${input}` : null),
	});

	test("exposes its name", () => {
		expect(paymentsHasher.hasherName).toBe("payments");
	});

	describe("hashing", () => {
		test("puts the name in front of the hash", async () => {
			expect(await paymentsHasher(context).hash("order-1")).toStrictEqual({ value: "payments:k1:order-1" });
		});

		test("accepts a `hash` that returns a string, async or not", async () => {
			const asyncHasher = hasher({ name: "payments", hash: async (input) => `k1:${input}` });
			const synchronousHasher = hasher({ name: "payments", hash: (input) => `k1:${input}` });

			expect(await asyncHasher(context).hash("order-1")).toStrictEqual({ value: "payments:k1:order-1" });
			expect(await synchronousHasher(context).hash("order-1")).toStrictEqual({ value: "payments:k1:order-1" });
		});

		test("puts the name in front of every other value the hash carries", async () => {
			const rotatingHasher = hasher({
				name: "payments",
				hash: () => ({ value: "k3", deprecatedValues: ["k1", "k2"], nextValues: ["k4"], nextValue: "k5" }),
				for: () => null,
			});

			expect(await rotatingHasher(context).hash("order-1")).toStrictEqual({
				value: "payments:k3",
				deprecatedValues: ["payments:k1", "payments:k2"],
				nextValues: ["payments:k4"],
				nextValue: "payments:k5",
			});
		});

		test("escapes a colon or percent sign in the name, so the first colon always ends it", async () => {
			const hashUnderName = async (name: string) =>
				(await hasher({ name, hash: () => ({ value: "k1" }), for: () => null })(context).hash("order-1")).value;

			expect(await hashUnderName("pay:100%")).toBe("pay%3A100%25:k1");
			expect(await hashUnderName("pay%3A")).toBe("pay%253A:k1");
		});
	});

	describe("for", () => {
		test("passes `for` the hash without the name, and adds the name to the hashes it makes", async () => {
			const boundHasher = await paymentsHasher(context).for("payments:k1:order-1");

			expect(await boundHasher?.("order-2")).toBe("payments:k1:order-2");
		});

		test("matches a name that has to be escaped", async () => {
			const escapedNameHasher = hasher({
				name: "pay:100%",
				hash: (input) => ({ value: `k1:${input}` }),
				for: (hash) => (hash.startsWith("k1:") ? async (input) => `k1:${input}` : null),
			});

			const boundHasher = await escapedNameHasher(context).for("pay%3A100%25:k1:order-1");

			expect(await boundHasher?.("order-2")).toBe("pay%3A100%25:k1:order-2");
		});

		test("accepts a `for` that is not async, and neither is the function it returns", async () => {
			const synchronousHasher = hasher({
				name: "payments",
				hash: (input) => ({ value: `${input}` }),
				for: () => (input) => `${input}`,
			});

			const boundHasher = await synchronousHasher(context).for("payments:order-1");

			expect(await boundHasher?.("order-2")).toBe("payments:order-2");
		});

		test("hashes with `hash` when no `for` is given", async () => {
			const singleKeyHasher = hasher({ name: "payments", hash: (input) => `k1:${input}` });

			const boundHasher = await singleKeyHasher(context).for("payments:k1:order-1");

			expect(await boundHasher?.("order-2")).toBe("payments:k1:order-2");
		});

		test("returns null when the given `for` does", async () => {
			expect(await paymentsHasher(context).for("payments:k0:order-1")).toBeNull();
		});

		test("returns null for a hash that carries another name, or none", async () => {
			const singleKeyHasher = hasher({ name: "payments", hash: (input) => `${input}` });

			expect(await singleKeyHasher(context).for("pay:order-1")).toBeNull();
			expect(await singleKeyHasher(context).for("payments-eu:order-1")).toBeNull();
			expect(await singleKeyHasher(context).for("order-1")).toBeNull();
		});
	});

	test("requires `for` when `hash` can return more than one value", () => {
		// @ts-expect-error `for` is missing
		hasher({ name: "payments", hash: () => ({ value: "k2", deprecatedValues: ["k1"] }) });
	});
});
