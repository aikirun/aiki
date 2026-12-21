import type { Logger } from "@aikirun/lib/logger";

export interface CodecContext {
	logger: Logger;
}

/**
 * Transforms a payload before Aiki stores it, and back when Aiki reads it.
 * `Encoded` is what `encode` returns; it is stored as JSON.
 */
export type Codec<Encoded> = {
	encode(payload: unknown): Promise<Encoded>;
	decode(encoded: unknown): Promise<unknown>;
};

export type CreateCodec<Encoded> = (context: CodecContext) => Codec<Encoded>;

/**
 * A codec that encrypts. An Aiki client created with one also needs a hasher. Without it, Aiki stores
 * a plain SHA-256 hash of each input, and a guessable input can be found from its hash.
 */
export type CreateEncryptingCodec<Encoded> = CreateCodec<Encoded> & { readonly encrypts: true };

export function isCreateEncryptingCodec<TCreateCodec extends CreateCodec<unknown>>(
	createCodec: TCreateCodec
): createCodec is TCreateCodec & CreateEncryptingCodec<unknown> {
	return "encrypts" in createCodec && createCodec.encrypts === true;
}
