import { hashInput, hasSha256Format } from "@aikirun/lib/crypto";
import type { RequireAtLeastOneProp } from "@aikirun/lib/object";
import type { Hash, Hasher, HasherContext } from "@aikirun/types/infra/hasher";

import type { NamedCreateHasher } from "./hasher";

export class DuplicateHasherNameError extends Error {
	public override readonly name = "DuplicateHasherNameError";
	public readonly hasherName: string;

	constructor(hasherName: string) {
		super(`Hasher names must be unique; "${hasherName}" appears more than once`);
		this.hasherName = hasherName;
	}
}

/** `"default"` is the hash Aiki makes when no hasher is configured. */
export type SwitchHashersMember = NamedCreateHasher | "default";

export type SwitchHashersParams = RequireAtLeastOneProp<
	{
		/** Makes all new hashes. */
		current: SwitchHashersMember;
		/** The hasher you'll switch to. Its hashes are already recognised. */
		next?: SwitchHashersMember;
		/** Hashers you've switched away from. Their hashes are still recognised. */
		deprecated?: SwitchHashersMember[];
	},
	"next" | "deprecated"
>;

const defaultHasher: Hasher = {
	hash: (input) => ({ value: hashInput(input) }),
	for: (hash) => (hasSha256Format(hash) ? hashInput : null),
};

function assertUniqueNames(members: SwitchHashersMember[]): void {
	const seenNames = new Set<string>();
	for (const member of members) {
		const hasherName = member === "default" ? "default" : member.hasherName;
		if (seenNames.has(hasherName)) {
			throw new DuplicateHasherNameError(hasherName);
		}
		seenNames.add(hasherName);
	}
}

function nextValuesOf(hash: Hash): string[] {
	const nextValues = hash.nextValues ?? [];
	return hash.nextValue === undefined ? nextValues : nextValues.concat(hash.nextValue);
}

function allValuesOf(hash: Hash): string[] {
	return [hash.value].concat(hash.deprecatedValues ?? [], nextValuesOf(hash));
}

/**
 * Combines hashers into one. New hashes come from `current`, and the other members' hashes are
 * still recognised. The `for()` method finds the member that made a hash, or returns null.
 * Throws `DuplicateHasherNameError` if any members share a name.
 */
export function switchHashers({
	current,
	next,
	deprecated = [],
}: SwitchHashersParams): (context: HasherContext) => Hasher {
	assertUniqueNames([current].concat(next ?? [], deprecated));

	return (context) => {
		const instantiateHasher = (member: SwitchHashersMember) => (member === "default" ? defaultHasher : member(context));
		const currentHasher = instantiateHasher(current);
		const nextHasher = next === undefined ? undefined : instantiateHasher(next);
		const deprecatedHashers = deprecated.map(instantiateHasher);

		return {
			hash: async (input) => {
				// Async, so a hasher that throws gives a failed promise instead. Otherwise the throw would skip
				// Promise.all, and nothing would handle the other hashers' failures.
				const computeHash = async (hasher: Hasher) => hasher.hash(input);
				const [currentHash, nextHash, deprecatedHashes] = await Promise.all([
					computeHash(currentHasher),
					nextHasher === undefined ? undefined : computeHash(nextHasher),
					Promise.all(deprecatedHashers.map(computeHash)),
				]);
				const deprecatedValues = (currentHash.deprecatedValues ?? []).concat(deprecatedHashes.flatMap(allValuesOf));
				const nextValues = nextValuesOf(currentHash).concat(nextHash === undefined ? [] : allValuesOf(nextHash));

				const combinedHash: Hash = { value: currentHash.value };
				if (deprecatedValues.length > 0) {
					combinedHash.deprecatedValues = deprecatedValues;
				}
				if (nextValues.length > 0) {
					combinedHash.nextValues = nextValues;
				}
				return combinedHash;
			},
			for: async (hash) => {
				for (const hasher of [currentHasher].concat(nextHasher ?? [], deprecatedHashers)) {
					const hasherForResult = hasher.for(hash);
					const boundHasher = hasherForResult instanceof Promise ? await hasherForResult : hasherForResult;
					if (boundHasher !== null) {
						return boundHasher;
					}
				}
				return null;
			},
		};
	};
}
