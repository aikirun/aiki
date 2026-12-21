import { noopLogger } from "@aikirun/lib/logger";
import type { Codec, CreateCodec, CreateEncryptingCodec } from "@aikirun/types/infra/codec";
import type { Hasher } from "@aikirun/types/infra/hasher";
import { ClientHasherMissingError } from "@aikirun/types/workflow/run";
import { describe, expect, test } from "vitest";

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
