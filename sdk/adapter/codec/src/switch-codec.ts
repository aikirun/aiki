import type { Codec, CodecContext } from "@aikirun/types/infra/codec";

import { InvalidEncodedValueError, isEncodedValue, type NamedCreateCodec } from "./codec";

export class UnknownCodecNameError extends Error {
	public override readonly name = "UnknownCodecNameError";
	public readonly codecName: string;
	public readonly knownCodecNames: string[];

	constructor(codecName: string, knownCodecNames: string[]) {
		super(`No codec named "${codecName}"; known: ${knownCodecNames.map((name) => `"${name}"`).join(", ")}`);
		this.codecName = codecName;
		this.knownCodecNames = knownCodecNames;
	}
}

export class DuplicateCodecNameError extends Error {
	public override readonly name = "DuplicateCodecNameError";
	public readonly codecName: string;

	constructor(codecName: string) {
		super(`Codec names must be unique; "${codecName}" appears more than once`);
		this.codecName = codecName;
	}
}

export interface SwitchCodecsParams<Encoded> {
	current: NamedCreateCodec<Encoded>;
	deprecated: NamedCreateCodec[];
}

function codecMembersByNameOrThrow(members: NamedCreateCodec[]): Map<string, NamedCreateCodec> {
	const membersByName = new Map<string, NamedCreateCodec>();
	for (const member of members) {
		if (membersByName.has(member.codecName)) {
			throw new DuplicateCodecNameError(member.codecName);
		}
		membersByName.set(member.codecName, member);
	}

	const codecNames = new Set(membersByName.keys());
	for (const member of members) {
		for (const deprecatedCodecName of member.deprecatedCodecNames ?? []) {
			if (codecNames.has(deprecatedCodecName)) {
				continue;
			}
			if (membersByName.has(deprecatedCodecName)) {
				throw new DuplicateCodecNameError(deprecatedCodecName);
			}
			membersByName.set(deprecatedCodecName, member);
		}
	}

	return membersByName;
}

/**
 * Encodes with the current codec. On decode, reads the stored `codecName`(s) and runs only the
 * member that wrote that value. A member that is a switch itself also decodes what its own
 * deprecated codecs wrote, unless another member has that name.
 * Throws `DuplicateCodecNameError` if any codecs share a name, or if two members that are
 * switches both have a deprecated codec with the same name.
 * Throws `UnknownCodecNameError` on decode when the payload's `codecName` matches no
 * member.
 */
export function switchCodecs<Encoded>({ current, deprecated }: SwitchCodecsParams<Encoded>): NamedCreateCodec<Encoded> {
	const membersByName = codecMembersByNameOrThrow([current, ...deprecated]);
	const knownCodecNames = Array.from(membersByName.keys());

	return Object.assign(
		(context: CodecContext): Codec<Encoded> => {
			const currentCodec = current(context);
			const codecsByMember = new Map<NamedCreateCodec, Codec<unknown>>([
				[current, currentCodec],
				...deprecated.map((member) => [member, member(context)] as const),
			]);

			return {
				encode: (payload) => currentCodec.encode(payload),
				decode: async (encoded) => {
					if (!isEncodedValue(encoded)) {
						throw new InvalidEncodedValueError(current.codecName);
					}

					const member = membersByName.get(encoded.codecName);
					const codec = member === undefined ? undefined : codecsByMember.get(member);
					if (codec === undefined) {
						throw new UnknownCodecNameError(encoded.codecName, knownCodecNames);
					}

					return codec.decode(encoded);
				},
			};
		},
		{
			codecName: current.codecName,
			deprecatedCodecNames: knownCodecNames.filter((codecName) => codecName !== current.codecName),
		}
	);
}
