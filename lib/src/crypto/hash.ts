import { createHash } from "node:crypto";

import { stableStringify } from "../json";

/**
 * Fast unsalted hash — for content addressing (input/definition fingerprints)
 * where the input need not be secret. If hashing a secret, it must be
 * high-entropy (e.g. a generated API key); never a user-chosen password —
 * those need a slow KDF (scrypt/Argon2) to compensate for low entropy.
 */
export function sha256(input: string): string {
	return createHash("sha256").update(input).digest("hex");
}

/** Whether `value` has the form of a {@link sha256} hash: 64 lowercase hex characters. */
export function hasSha256Format(value: string): boolean {
	return /^[0-9a-f]{64}$/.test(value);
}

export function hashInput(input: unknown): string {
	return sha256(stableStringify({ input }));
}
