import { noopLogger } from "@aikirun/lib/logger";
import type { Codec, CreateCodec, CreateEncryptingCodec } from "@aikirun/types/infra/codec";
import type { Hasher } from "@aikirun/types/infra/hasher";
import { INTERNAL } from "@aikirun/types/symbols";
import { ClientHasherMissingError } from "@aikirun/types/workflow/run";
import { describe, expect, test, vi } from "vitest";

import { client } from "./client";

const handler = async () => new Response();

describe("client codec output must survive a JSON round trip", () => {
	test("accepts a client without a codec", () => {
		expect(client({ handler, logger: noopLogger })).toBeDefined();
	});

	test("accepts a hand-written codec that encodes to a string", () => {
		client({
			handler,
			logger: noopLogger,
			codec: () => ({
				encode: async (payload) => JSON.stringify(payload),
				decode: async (encoded) => JSON.parse(String(encoded)),
			}),
		});
	});

	test("accepts a codec defined elsewhere and passed by name", () => {
		const jsonCodec: CreateCodec<string> = () => ({
			encode: async (payload) => JSON.stringify(payload),
			decode: async (encoded) => JSON.parse(String(encoded)),
		});
		client({ handler, logger: noopLogger, codec: jsonCodec });
	});

	test("rejects a hand-written codec that encodes to raw bytes", () => {
		// @ts-expect-error encoded.iv is binary data
		client({
			handler,
			logger: noopLogger,
			codec: () => ({
				encode: async () => ({ iv: new Uint8Array(12), ct: "…" }),
				decode: async (encoded) => encoded,
			}),
		});
	});

	test("requires a hand-written codec to declare its output type", () => {
		// @ts-expect-error CreateCodec requires its Encoded type argument
		const erased: CreateCodec = () => ({
			encode: async (payload: unknown) => JSON.stringify(payload),
			decode: async (encoded: unknown) => JSON.parse(String(encoded)),
		});
		expect(erased).toBeDefined();
	});
});

describe("client with a codec that encrypts", () => {
	const encryptingCodec: CreateEncryptingCodec<string> = Object.assign(
		(): Codec<string> => ({
			encode: async (payload) => JSON.stringify(payload),
			decode: async (encoded) => JSON.parse(String(encoded)),
		}),
		{ encrypts: true as const }
	);

	test("requires a hasher", () => {
		const createEmbeddedClient = () =>
			// @ts-expect-error hasher is missing
			client({ handler, logger: noopLogger, codec: encryptingCodec });
		const createRemoteClient = () =>
			// @ts-expect-error hasher is missing
			client({ url: "http://localhost:9850", logger: noopLogger, codec: encryptingCodec });

		expect(createEmbeddedClient).toThrow(new ClientHasherMissingError({ type: "client" }));
		expect(createRemoteClient).toThrow(new ClientHasherMissingError({ type: "client" }));
	});

	test("accepts it with a hasher", () => {
		const createHasher = (): Hasher => ({
			hash: () => ({ value: "input-hash" }),
			for: () => null,
		});

		client({ handler, logger: noopLogger, codec: encryptingCodec, hasher: createHasher });
		client({ url: "http://localhost:9850", logger: noopLogger, codec: encryptingCodec, hasher: createHasher });
	});
});

describe("client hasher", () => {
	test("uses a hasher with a hash method as it is, without a warning", () => {
		const warn = vi.fn();
		const hasher: Hasher = {
			hash: async () => ({ value: "input-hash" }),
			for: async () => null,
		};

		const aikiClient = client({ handler, logger: { ...noopLogger, warn }, hasher: () => hasher });

		expect(aikiClient[INTERNAL].hasher).toBe(hasher);
		expect(warn).not.toHaveBeenCalled();
	});

	test("gives a callable hasher a hash method that calls it, and keeps its for method", async () => {
		const aikiClient = client({
			handler,
			logger: noopLogger,
			hasher: () =>
				Object.assign(async (input: unknown) => ({ value: `hash of ${input}` }), {
					for: async (hash: string) => async (input: unknown) => `hash of ${input}, made like ${hash}`,
				}),
		});
		const hasher = aikiClient[INTERNAL].hasher;
		const boundHasher = await hasher?.for("hash of apples");

		expect(await hasher?.hash("pears")).toEqual({ value: "hash of pears" });
		expect(await boundHasher?.("pears")).toBe("hash of pears, made like hash of apples");
	});

	test("warns that a callable hasher is deprecated", () => {
		const warn = vi.fn();

		client({
			handler,
			logger: { ...noopLogger, warn },
			hasher: () => Object.assign(async () => ({ value: "input-hash" }), { for: async () => null }),
		});

		expect(warn.mock.calls).toEqual([
			[
				"A callable client hasher is deprecated, and support for it will be removed in the next release; return an object with `hash` and `for` methods instead",
			],
		]);
	});
});
