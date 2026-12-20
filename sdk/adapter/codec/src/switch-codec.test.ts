import { noopLogger } from "@aikirun/lib/logger";
import { describe, expect, expectTypeOf, test } from "vitest";

import { codec, type EncodedValue, InvalidEncodedValueError, type NamedCreateCodec } from "./codec";
import { pipeCodecs } from "./pipe-codec";
import { DuplicateCodecNameError, switchCodecs, UnknownCodecNameError } from "./switch-codec";

describe("switchCodecs", () => {
	const v2Codec = codec({
		name: "v2",
		encode: (payload) => ({ v2: JSON.stringify(payload) }),
		decode: (encoded) => JSON.parse(encoded.v2),
	});
	const v1Codec = codec({
		name: "v1",
		encode: (payload) => ({ v1: JSON.stringify(payload) }),
		decode: (encoded) => JSON.parse(encoded.v1),
	});
	const switched = switchCodecs({ current: v2Codec, deprecated: [v1Codec] })({ logger: noopLogger });

	test("encode uses the current member", async () => {
		const payload = { name: "alice" };
		expect(await switched.encode(payload)).toEqual({
			codecName: "v2",
			body: { v2: JSON.stringify(payload) },
		});
	});

	test("decode runs the member that wrote the value", async () => {
		const payload = { name: "alice" };
		expect(
			await switched.decode({
				codecName: "v2",
				body: { v2: JSON.stringify(payload) },
			})
		).toEqual(payload);
		expect(
			await switched.decode({
				codecName: "v1",
				body: { v1: JSON.stringify(payload) },
			})
		).toEqual(payload);
	});

	test("decodes what the next codec wrote, and still encodes with the current one", async () => {
		const payload = { name: "alice" };
		const switchedToNext = switchCodecs({ current: v1Codec, next: v2Codec })({ logger: noopLogger });

		expect(await switchedToNext.encode(payload)).toEqual({
			codecName: "v1",
			body: { v1: JSON.stringify(payload) },
		});
		expect(
			await switchedToNext.decode({
				codecName: "v2",
				body: { v2: JSON.stringify(payload) },
			})
		).toEqual(payload);
	});

	test("decode rejects a codecName that matches no member", async () => {
		await expect(
			switched.decode({
				codecName: "v0",
				body: { v0: { name: "alice" } },
			})
		).rejects.toMatchObject({
			name: "UnknownCodecNameError",
			codecName: "v0",
			knownCodecNames: ["v2", "v1"],
			message: 'No codec named "v0"; known: "v2", "v1"',
		});
		await expect(
			switched.decode({
				codecName: "v0",
				body: { v0: { name: "alice" } },
			})
		).rejects.toBeInstanceOf(UnknownCodecNameError);
	});

	test("decode rejects a value that was not encoded", async () => {
		await expect(switched.decode({ name: "alice" })).rejects.toMatchObject({
			name: "InvalidEncodedValueError",
			codecName: "v2",
		});
		await expect(switched.decode({ name: "alice" })).rejects.toBeInstanceOf(InvalidEncodedValueError);
	});

	test("rejects duplicate member names at construction", () => {
		expect(() => switchCodecs({ current: v2Codec, deprecated: [v2Codec] })).toThrow(DuplicateCodecNameError);
		expect(() => switchCodecs({ current: v2Codec, deprecated: [v2Codec] })).toThrow(
			'Codec names must be unique; "v2" appears more than once'
		);
		expect(() => switchCodecs({ current: v2Codec, next: v2Codec })).toThrow(DuplicateCodecNameError);
		expect(() => switchCodecs({ current: v2Codec, next: v1Codec, deprecated: [v1Codec] })).toThrow(
			new DuplicateCodecNameError("v1")
		);
	});

	test("requires another codec beside the current one", () => {
		// @ts-expect-error neither next nor deprecated is given
		switchCodecs({ current: v2Codec });
	});

	test("exposes the current codec name", () => {
		expect(switchCodecs({ current: v2Codec, deprecated: [v1Codec] }).codecName).toBe("v2");
	});

	test("reports the current member's output type", () => {
		expectTypeOf(switchCodecs({ current: v2Codec, deprecated: [v1Codec] })).toEqualTypeOf<
			NamedCreateCodec<EncodedValue<{ v2: string }>>
		>();
		expectTypeOf(switchCodecs({ current: v2Codec, next: v1Codec })).toEqualTypeOf<
			NamedCreateCodec<EncodedValue<{ v2: string }>>
		>();
	});

	describe("with a member that is a switch itself", () => {
		const context = { logger: noopLogger };
		const v3Codec = codec({
			name: "v3",
			encode: (payload) => ({ v3: JSON.stringify(payload) }),
			decode: (encoded) => JSON.parse(encoded.v3),
		});
		const compressionCodec = codec({
			name: "compression",
			encode: (payload) => ({ compressed: JSON.stringify(payload) }),
			decode: (encoded) => JSON.parse(encoded.compressed),
		});
		const innerSwitch = switchCodecs({ current: v2Codec, deprecated: [v1Codec] });
		const payload = { name: "alice" };
		const encodedByV1 = { codecName: "v1", body: { v1: JSON.stringify(payload) } };

		test("decodes what a deprecated codec wrote when its switch is nested two levels deep", async () => {
			const v4Codec = codec({
				name: "v4",
				encode: (value) => ({ v4: JSON.stringify(value) }),
				decode: (encoded) => JSON.parse(encoded.v4),
			});
			const middleSwitch = switchCodecs({ current: v3Codec, deprecated: [innerSwitch] });
			const outerSwitch = switchCodecs({ current: v4Codec, deprecated: [middleSwitch] });

			expect(await outerSwitch(context).decode(encodedByV1)).toEqual(payload);
		});

		test("decodes what the deprecated member of the current switch wrote", async () => {
			const outerSwitch = switchCodecs({ current: innerSwitch, deprecated: [v3Codec] });

			expect(await outerSwitch(context).decode(encodedByV1)).toEqual(payload);
		});

		test("decodes what the next member of a nested switch wrote", async () => {
			const switchWithNextV1 = switchCodecs({ current: v2Codec, next: v1Codec });
			const outerSwitch = switchCodecs({ current: v3Codec, deprecated: [switchWithNextV1] });

			expect(await outerSwitch(context).decode(encodedByV1)).toEqual(payload);
		});

		test("decodes what a pipe wrote before its last member became a switch", async () => {
			const encodedByPipe = await pipeCodecs(compressionCodec, v1Codec)(context).encode(payload);

			const outerSwitch = switchCodecs({ current: v3Codec, deprecated: [pipeCodecs(compressionCodec, innerSwitch)] });

			expect(await outerSwitch(context).decode(encodedByPipe)).toEqual(payload);
		});

		test("decodes with the member that writes a name, not with one that can only read it", async () => {
			const pipeWithInnerSwitch = pipeCodecs(compressionCodec, innerSwitch);
			const switchWithCurrentV1 = switchCodecs({ current: v1Codec, deprecated: [pipeWithInnerSwitch] });
			const switchWithDeprecatedV1 = switchCodecs({ current: pipeWithInnerSwitch, deprecated: [v1Codec] });

			expect(await switchWithCurrentV1(context).decode(encodedByV1)).toEqual(payload);
			expect(await switchWithDeprecatedV1(context).decode(encodedByV1)).toEqual(payload);
		});

		test("rejects two members that can only read the same name, at construction", () => {
			const switchWithDeprecatedV1 = switchCodecs({ current: v3Codec, deprecated: [v1Codec] });

			expect(() => switchCodecs({ current: innerSwitch, deprecated: [switchWithDeprecatedV1] })).toThrow(
				new DuplicateCodecNameError("v1")
			);
		});

		test("names the inner switch's members when a codecName matches none", async () => {
			const outerSwitch = switchCodecs({ current: v3Codec, deprecated: [innerSwitch] });

			await expect(outerSwitch(context).decode({ codecName: "v0", body: {} })).rejects.toMatchObject({
				name: "UnknownCodecNameError",
				codecName: "v0",
				knownCodecNames: ["v3", "v2", "v1"],
			});
		});
	});
});
