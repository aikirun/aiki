import { hashInput } from "@aikirun/lib/crypto";
import { noopLogger } from "@aikirun/lib/logger";
import type { HasherContext } from "@aikirun/types/infra/hasher";
import { describe, expect, test } from "vitest";

import { hasher, type NamedCreateHasher } from "./hasher";
import { DuplicateHasherNameError, switchHashers } from "./switch-hashers";

const context = { logger: noopLogger };
const plainHash = hashInput("order-1");

/** Its hashes read `name:key:input`, so a test can write out every hash it expects. */
function namedHasher(name: string, keys: { current: string; previous?: string[]; next?: string[] }): NamedCreateHasher {
	const heldKeys = [keys.current].concat(keys.previous ?? [], keys.next ?? []);

	return hasher({
		name,
		hash: (input) => ({
			value: `${keys.current}:${input}`,
			deprecatedValues: (keys.previous ?? []).map((key) => `${key}:${input}`),
			nextValues: (keys.next ?? []).map((key) => `${key}:${input}`),
		}),
		for: (hash) => {
			const key = heldKeys.find((heldKey) => hash.startsWith(`${heldKey}:`));
			return key === undefined ? null : async (input) => `${key}:${input}`;
		},
	});
}

describe("switchHashers", () => {
	describe("hashing", () => {
		test("returns the current hasher's hash, with the others' as next and deprecated values", async () => {
			const switchedHasher = switchHashers({
				current: namedHasher("payments", { current: "k1" }),
				next: namedHasher("ledger", { current: "k2" }),
				deprecated: [namedHasher("billing", { current: "k3" }), namedHasher("invoices", { current: "k4" })],
			})(context);

			expect(await switchedHasher.hash("order-1")).toStrictEqual({
				value: "payments:k1:order-1",
				deprecatedValues: ["billing:k3:order-1", "invoices:k4:order-1"],
				nextValues: ["ledger:k2:order-1"],
			});
		});

		test("keeps the current hasher's own next and deprecated values", async () => {
			const switchedHasher = switchHashers({
				current: namedHasher("payments", { current: "k2", previous: ["k1"], next: ["k3"] }),
				next: namedHasher("ledger", { current: "k5" }),
				deprecated: [namedHasher("billing", { current: "k4" })],
			})(context);

			expect(await switchedHasher.hash("order-1")).toStrictEqual({
				value: "payments:k2:order-1",
				deprecatedValues: ["payments:k1:order-1", "billing:k4:order-1"],
				nextValues: ["payments:k3:order-1", "ledger:k5:order-1"],
			});
		});

		test("returns all of a deprecated hasher's values as deprecated, even its next ones", async () => {
			const switchedHasher = switchHashers({
				current: namedHasher("payments", { current: "k1" }),
				deprecated: [namedHasher("billing", { current: "k3", previous: ["k2"], next: ["k4"] })],
			})(context);

			expect(await switchedHasher.hash("order-1")).toStrictEqual({
				value: "payments:k1:order-1",
				deprecatedValues: ["billing:k3:order-1", "billing:k2:order-1", "billing:k4:order-1"],
			});
		});

		test("returns all of the next hasher's values as next, even its deprecated ones", async () => {
			const switchedHasher = switchHashers({
				current: namedHasher("payments", { current: "k1" }),
				next: namedHasher("ledger", { current: "k3", previous: ["k2"], next: ["k4"] }),
			})(context);

			expect(await switchedHasher.hash("order-1")).toStrictEqual({
				value: "payments:k1:order-1",
				nextValues: ["ledger:k3:order-1", "ledger:k2:order-1", "ledger:k4:order-1"],
			});
		});

		test("includes a hash that a member returns in the deprecated nextValue field", async () => {
			const paymentsHasher = hasher({
				name: "payments",
				hash: () => ({ value: "k1", nextValue: "k2" }),
				for: () => null,
			});

			expect(
				await switchHashers({ current: paymentsHasher, deprecated: ["default"] })(context).hash("order-1")
			).toStrictEqual({
				value: "payments:k1",
				deprecatedValues: [plainHash],
				nextValues: ["payments:k2"],
			});
			expect(
				await switchHashers({ current: "default", deprecated: [paymentsHasher] })(context).hash("order-1")
			).toStrictEqual({
				value: plainHash,
				deprecatedValues: ["payments:k1", "payments:k2"],
			});
		});

		test('uses the plain hash for "default", whatever its role', async () => {
			const paymentsHasher = namedHasher("payments", { current: "k1" });

			expect(await switchHashers({ current: "default", next: paymentsHasher })(context).hash("order-1")).toStrictEqual({
				value: plainHash,
				nextValues: ["payments:k1:order-1"],
			});
			expect(await switchHashers({ current: paymentsHasher, next: "default" })(context).hash("order-1")).toStrictEqual({
				value: "payments:k1:order-1",
				nextValues: [plainHash],
			});
			expect(
				await switchHashers({ current: paymentsHasher, deprecated: ["default"] })(context).hash("order-1")
			).toStrictEqual({
				value: "payments:k1:order-1",
				deprecatedValues: [plainHash],
			});
		});

		// The test runner fails on an unhandled rejection, so it would report a failure that was left behind.
		test("rejects, leaving no failure unhandled, when more than one member fails", async () => {
			const failingHasher = hasher({
				name: "payments",
				hash: async () => {
					throw new Error("Key lookup failed");
				},
				for: () => null,
			});
			const inputThePlainHashRefuses = new Date(0);

			await expect(
				switchHashers({ current: failingHasher, deprecated: ["default"] })(context).hash(inputThePlainHashRefuses)
			).rejects.toThrow();
		});
	});

	describe("for", () => {
		test("hashes under the member whose name the hash carries, whatever its role", async () => {
			const switchedHasher = switchHashers({
				current: namedHasher("payments", { current: "k1" }),
				next: namedHasher("ledger", { current: "k1" }),
				deprecated: [namedHasher("billing", { current: "k1" }), namedHasher("invoices", { current: "k1" })],
			})(context);

			expect(await (await switchedHasher.for("payments:k1:order-1"))?.("order-2")).toBe("payments:k1:order-2");
			expect(await (await switchedHasher.for("ledger:k1:order-1"))?.("order-2")).toBe("ledger:k1:order-2");
			expect(await (await switchedHasher.for("billing:k1:order-1"))?.("order-2")).toBe("billing:k1:order-2");
			expect(await (await switchedHasher.for("invoices:k1:order-1"))?.("order-2")).toBe("invoices:k1:order-2");
		});

		test("returns null for a hash made by a hasher that is not a member", async () => {
			const switchedHasher = switchHashers({
				current: namedHasher("payments", { current: "k1" }),
				deprecated: ["default"],
			})(context);

			expect(await switchedHasher.for("billing:k1:order-1")).toBeNull();
		});

		test('finds "default" from a plain hash, but only when it is a member', async () => {
			const paymentsHasher = namedHasher("payments", { current: "k1" });
			const hasherWithDefault = switchHashers({ current: paymentsHasher, deprecated: ["default"] })(context);
			const hasherWithoutDefault = switchHashers({
				current: paymentsHasher,
				deprecated: [namedHasher("ledger", { current: "k1" })],
			})(context);

			expect(await (await hasherWithDefault.for(plainHash))?.("order-2")).toBe(hashInput("order-2"));
			expect(await hasherWithoutDefault.for(plainHash)).toBeNull();
		});
	});

	test("requires another hasher beside the current one", () => {
		const paymentsHasher = namedHasher("payments", { current: "k1" });

		// @ts-expect-error neither next nor deprecated is given
		switchHashers({ current: paymentsHasher });
	});

	test("refuses members that share a name", () => {
		const paymentsHasher = namedHasher("payments", { current: "k1" });

		expect(() => switchHashers({ current: paymentsHasher, deprecated: [paymentsHasher] })).toThrow(
			new DuplicateHasherNameError("payments")
		);
		expect(() => switchHashers({ current: paymentsHasher, next: paymentsHasher })).toThrow(DuplicateHasherNameError);
		expect(() => switchHashers({ current: "default", deprecated: ["default"] })).toThrow(DuplicateHasherNameError);
	});

	test("gives every member the client's context, once per client", async () => {
		const receivedContexts: HasherContext[] = [];
		const recordingHasher = (name: string): NamedCreateHasher =>
			Object.assign(
				(memberContext: HasherContext) => {
					receivedContexts.push(memberContext);
					return namedHasher(name, { current: "k1" })(memberContext);
				},
				{ hasherName: name }
			);

		const switchedHasher = switchHashers({
			current: recordingHasher("payments"),
			next: recordingHasher("ledger"),
			deprecated: [recordingHasher("billing")],
		})(context);
		await switchedHasher.hash("order-1");
		await switchedHasher.hash("order-2");
		await switchedHasher.for("billing:k1:order-1");

		expect(receivedContexts).toEqual([context, context, context]);
	});
});
