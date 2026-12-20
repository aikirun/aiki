import { noopLogger } from "@aikirun/lib/logger";
import type { CreateEncryptingCodec } from "@aikirun/types/infra/codec";
import { describe, expect, expectTypeOf, test } from "vitest";

import { type CreateNamedCodec, codec, type EncodedValue } from "./codec";
import { pipeCodecs } from "./pipe-codec";

describe("pipeCodecs", () => {
	const inner = codec({
		name: "inner",
		encode: (payload) => ({ inner: JSON.stringify(payload) }),
		decode: (encoded) => JSON.parse(encoded.inner),
	});
	const middle = codec({
		name: "middle",
		encode: (payload) => ({ middle: JSON.stringify(payload) }),
		decode: (encoded) => JSON.parse(encoded.middle),
	});
	const outer = codec({
		name: "outer",
		encode: (payload) => ({ outer: JSON.stringify(payload) }),
		decode: (encoded) => JSON.parse(encoded.outer),
	});
	const encryptingCodec = codec({
		name: "encrypting",
		encode: (payload) => ({ encrypted: JSON.stringify(payload) }),
		decode: (encoded) => JSON.parse(encoded.encrypted),
		encrypts: true,
	});
	const piped = pipeCodecs(inner, middle, outer)({ logger: noopLogger });

	test("encode stacks codecs in order", async () => {
		const payload = { name: "alice" };
		expect(await piped.encode(payload)).toEqual({
			codecName: "outer",
			body: {
				outer: JSON.stringify({
					codecName: "middle",
					body: {
						middle: JSON.stringify({
							codecName: "inner",
							body: { inner: JSON.stringify(payload) },
						}),
					},
				}),
			},
		});
	});

	test("decode reverses the stack and recovers the payload", async () => {
		const payload = { name: "alice" };
		const encoded = await piped.encode(payload);
		expect(await piped.decode(encoded)).toEqual(payload);
	});

	test("exposes the outermost codec name", () => {
		expect(pipeCodecs(inner, middle, outer).codecName).toBe("outer");
		expect(pipeCodecs(inner).codecName).toBe("inner");
	});

	test("reports the outermost member's output type", () => {
		expectTypeOf(pipeCodecs(inner, middle, outer)).toEqualTypeOf<CreateNamedCodec<EncodedValue<{ outer: string }>>>();
		expectTypeOf(pipeCodecs(inner)).toEqualTypeOf<CreateNamedCodec<EncodedValue<{ inner: string }>>>();
	});

	test("encrypts when any member does", () => {
		expect(pipeCodecs(encryptingCodec).encrypts).toBe(true);
		expect(pipeCodecs(encryptingCodec, outer).encrypts).toBe(true);
		expect(pipeCodecs(inner, encryptingCodec, outer).encrypts).toBe(true);
		expect(pipeCodecs(inner, encryptingCodec).encrypts).toBe(true);
		expect(pipeCodecs(inner, outer)).not.toHaveProperty("encrypts");
	});

	test("reports the pipe as encrypting when any member does", () => {
		expectTypeOf(pipeCodecs(encryptingCodec)).toEqualTypeOf<
			CreateNamedCodec<EncodedValue<{ encrypted: string }>> & CreateEncryptingCodec<EncodedValue<{ encrypted: string }>>
		>();
		expectTypeOf(pipeCodecs(encryptingCodec, outer)).toEqualTypeOf<
			CreateNamedCodec<EncodedValue<{ outer: string }>> & CreateEncryptingCodec<EncodedValue<{ outer: string }>>
		>();
		expectTypeOf(pipeCodecs(inner, encryptingCodec, outer)).toEqualTypeOf<
			CreateNamedCodec<EncodedValue<{ outer: string }>> & CreateEncryptingCodec<EncodedValue<{ outer: string }>>
		>();
		expectTypeOf(pipeCodecs(inner, encryptingCodec)).toEqualTypeOf<
			CreateNamedCodec<EncodedValue<{ encrypted: string }>> & CreateEncryptingCodec<EncodedValue<{ encrypted: string }>>
		>();
	});
});
