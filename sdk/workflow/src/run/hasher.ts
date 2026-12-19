import { hashInput, hasSha256Format } from "@aikirun/lib/crypto";
import type { Hash, Hasher } from "@aikirun/types/infra/hasher";

/**
 * Hashes a run's input with the client's hasher, or with `hashInput` if it has none.
 *
 * `clientHasherApplied` is false if the hash is the plain one, even when the client's hasher made it.
 */
export async function hashWorkflowRunInput(
	clientHasher: Hasher | undefined,
	input: unknown
): Promise<{ inputHash: Hash; clientHasherApplied: boolean }> {
	if (!clientHasher) {
		return { inputHash: { value: hashInput(input) }, clientHasherApplied: false };
	}

	const inputHashResult = clientHasher.hash(input);
	const inputHash = inputHashResult instanceof Promise ? await inputHashResult : inputHashResult;
	const isPlainHash = hasSha256Format(inputHash.value) && inputHash.value === hashInput(input);

	return { inputHash, clientHasherApplied: !isPlainHash };
}
