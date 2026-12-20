import type { Codec, CodecContext } from "@aikirun/types/infra/codec";

import { type CreateCombinedCodec, type CreateNamedCodec, isCreateEncryptingCodec } from "./codec";

type EncodedOf<TCreateCodec extends CreateNamedCodec> =
	TCreateCodec extends CreateNamedCodec<infer Encoded> ? Encoded : never;

/**
 * Encodes through each codec in order. Decodes in reverse order.
 * Example: `pipeCodecs(compress, encrypt, offloadToS3)`.
 * The stored value is whatever the last member writes, so that is the output type it reports.
 */
export function pipeCodecs<Only extends CreateNamedCodec>(only: Only): CreateCombinedCodec<[Only], EncodedOf<Only>>;
export function pipeCodecs<
	First extends CreateNamedCodec,
	Inner extends CreateNamedCodec[],
	Last extends CreateNamedCodec,
>(first: First, ...rest: [...Inner, Last]): CreateCombinedCodec<[First, ...Inner, Last], EncodedOf<Last>>;
export function pipeCodecs(first: CreateNamedCodec, ...rest: CreateNamedCodec[]): CreateNamedCodec {
	const members = [first, ...rest];
	const outermost = rest.at(-1) ?? first;

	const pipedCodec = Object.assign(
		(context: CodecContext): Codec<unknown> => {
			const codecs = members.map((member) => member(context));

			return {
				encode: async (payload) => {
					let encoded: unknown = payload;
					for (const codec of codecs) {
						encoded = await codec.encode(encoded);
					}
					return encoded;
				},
				decode: async (encoded) => {
					let decoded: unknown = encoded;
					for (let index = codecs.length - 1; index >= 0; index--) {
						const codec = codecs[index];
						if (codec === undefined) {
							continue;
						}
						decoded = await codec.decode(decoded);
					}
					return decoded;
				},
			};
		},
		{ codecName: outermost.codecName, otherCodecNames: outermost.otherCodecNames ?? [] }
	);

	return members.some(isCreateEncryptingCodec) ? Object.assign(pipedCodec, { encrypts: true as const }) : pipedCodec;
}
