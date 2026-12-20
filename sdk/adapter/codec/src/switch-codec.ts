import type { RequireAtLeastOneProp } from "@aikirun/lib/object";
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

export type SwitchCodecsParams<Encoded> = RequireAtLeastOneProp<
	{
		/** Encodes all new values. */
		current: NamedCreateCodec<Encoded>;
		/** The codec you'll switch to. Its values can already be decoded. */
		next?: NamedCreateCodec;
		/** Codecs you've switched away from. Their values can still be decoded. */
		deprecated?: NamedCreateCodec[];
	},
	"next" | "deprecated"
>;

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
		for (const otherCodecName of member.otherCodecNames ?? []) {
			if (codecNames.has(otherCodecName)) {
				continue;
			}
			if (membersByName.has(otherCodecName)) {
				throw new DuplicateCodecNameError(otherCodecName);
			}
			membersByName.set(otherCodecName, member);
		}
	}

	return membersByName;
}

/**
 * Encodes with the current codec. On decode, reads the stored `codecName`(s) and runs only the
 * member that wrote that value. A member that is a switch itself also decodes what its own
 * next and deprecated codecs wrote, unless another member has that name.
 * Throws `DuplicateCodecNameError` if any codecs share a name, or if two members that are
 * switches both have a next or deprecated codec with the same name.
 * Throws `UnknownCodecNameError` on decode when the payload's `codecName` matches no
 * member.
 */
export function switchCodecs<Encoded>({
	current,
	next,
	deprecated = [],
}: SwitchCodecsParams<Encoded>): NamedCreateCodec<Encoded> {
	const otherMembers = next === undefined ? deprecated : [next].concat(deprecated);
	const membersByName = codecMembersByNameOrThrow([current, ...otherMembers]);
	const knownCodecNames = Array.from(membersByName.keys());

	return Object.assign(
		(context: CodecContext): Codec<Encoded> => {
			const currentCodec = current(context);
			const codecsByMember = new Map<NamedCreateCodec, Codec<unknown>>([
				[current, currentCodec],
				...otherMembers.map((member) => [member, member(context)] as const),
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
			otherCodecNames: knownCodecNames.filter((codecName) => codecName !== current.codecName),
		}
	);
}
