import type { Serializable } from "@aikirun/lib/serializable";
import type { Codec, CreateCodec, CreateEncryptingCodec } from "@aikirun/types/infra/codec";

export type CodecParams<Encoded> = {
	name: string;
	encode: (payload: unknown) => Encoded | Promise<Encoded>;
	decode: (encoded: Encoded) => unknown | Promise<unknown>;
	/** Set to `true` when `encode` encrypts the payload. An Aiki client created with this codec then needs a hasher too. */
	encrypts?: boolean;
};

export type CreateNamedCodec<Encoded = unknown> = CreateCodec<Encoded> & {
	/** The name stored with every value this codec encodes. */
	readonly codecName: string;
	/** The names of other codecs whose values this one also decodes. */
	readonly otherCodecNames?: readonly string[];
};

/** @deprecated Use {@link CreateNamedCodec}. */
export type NamedCreateCodec<Encoded = unknown> = CreateNamedCodec<Encoded>;

export type CreateCombinedCodec<Writers extends CreateNamedCodec[], Encoded> =
	Extract<Writers[number], CreateEncryptingCodec<unknown>> extends never
		? CreateNamedCodec<Encoded>
		: CreateNamedCodec<Encoded> & CreateEncryptingCodec<Encoded>;

export function isCreateEncryptingCodec(
	createCodec: CreateNamedCodec
): createCodec is CreateNamedCodec & CreateEncryptingCodec<unknown> {
	return "encrypts" in createCodec && createCodec.encrypts === true;
}

export class InvalidEncodedValueError extends Error {
	public override readonly name = "InvalidEncodedValueError";
	public readonly codecName: string;

	constructor(codecName: string) {
		super(`Codec "${codecName}" received a value that was not produced by encode`);
		this.codecName = codecName;
	}
}

export class CodecNameMismatchError extends Error {
	public override readonly name = "CodecNameMismatchError";
	public readonly codecName: string;
	public readonly payloadName: string;

	constructor(codecName: string, payloadName: string) {
		super(`Codec name mismatch: expected "${codecName}", got "${payloadName}"`);
		this.codecName = codecName;
		this.payloadName = payloadName;
	}
}

export type EncodedValue<Body = unknown> = {
	codecName: string;
	body: Body;
};

export function isEncodedValue(payload: unknown): payload is EncodedValue {
	return (
		typeof payload === "object" &&
		payload !== null &&
		"codecName" in payload &&
		"body" in payload &&
		typeof (payload as EncodedValue).codecName === "string"
	);
}

/** A value carrying this codec's name was written by its `encode`, so its body has that codec's `Encoded` type. */
function isWrittenBy<Encoded>(encoded: EncodedValue, codecName: string): encoded is EncodedValue<Encoded> {
	return encoded.codecName === codecName;
}

export function codec<Encoded = never, Encrypts extends boolean = false>(
	params: CodecParams<Encoded> & { encrypts?: Encrypts } & Serializable<Encoded, "encoded">
): Encrypts extends true
	? CreateNamedCodec<EncodedValue<Encoded>> & CreateEncryptingCodec<EncodedValue<Encoded>>
	: CreateNamedCodec<EncodedValue<Encoded>>;
export function codec<Encoded>({
	name,
	encode,
	decode,
	encrypts,
}: CodecParams<Encoded>): CreateNamedCodec<EncodedValue<Encoded>> {
	const create: CreateNamedCodec<EncodedValue<Encoded>> = Object.assign(
		(): Codec<EncodedValue<Encoded>> => ({
			encode: async (payload) => {
				const body = encode(payload);
				return {
					codecName: name,
					body: body instanceof Promise ? await body : body,
				};
			},
			decode: async (encoded) => {
				if (!isEncodedValue(encoded)) {
					throw new InvalidEncodedValueError(name);
				}

				if (!isWrittenBy<Encoded>(encoded, name)) {
					throw new CodecNameMismatchError(name, encoded.codecName);
				}

				const decoded = decode(encoded.body);

				return decoded instanceof Promise ? await decoded : decoded;
			},
		}),
		{ codecName: name }
	);

	return encrypts === true ? Object.assign(create, { encrypts: true as const }) : create;
}
