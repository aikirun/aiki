import { hashInput } from "@aikirun/lib/crypto";
import { describe, expect, test } from "vitest";

import { hashWorkflowRunInput } from "./hasher";

describe("hashWorkflowRunInput", () => {
	const input = { orderId: "order-1" };

	test("hashes with the plain function when the client has no hasher", async () => {
		expect(await hashWorkflowRunInput(undefined, input)).toEqual({
			inputHash: { value: hashInput(input) },
			clientHasherApplied: false,
		});
	});

	test("keeps every value of the client hasher's hash and declares it applied", async () => {
		const inputHash = { value: "payments:k2", deprecatedValues: ["payments:k1"], nextValues: ["payments:k3"] };
		const clientHasher = { hash: async () => inputHash, for: async () => null };

		expect(await hashWorkflowRunInput(clientHasher, input)).toEqual({
			inputHash,
			clientHasherApplied: true,
		});
	});

	test("declares the client hasher not applied when it returns the plain hash", async () => {
		const inputHash = { value: hashInput(input), nextValues: ["payments:k1"] };
		const clientHasher = { hash: async () => inputHash, for: async () => null };

		expect(await hashWorkflowRunInput(clientHasher, input)).toEqual({
			inputHash,
			clientHasherApplied: false,
		});
	});

	test("declares the client hasher applied when its hash only looks like a plain hash", async () => {
		const inputHash = { value: hashInput({ salted: input }) };
		const clientHasher = { hash: async () => inputHash, for: async () => null };

		expect(await hashWorkflowRunInput(clientHasher, input)).toEqual({
			inputHash,
			clientHasherApplied: true,
		});
	});
});
