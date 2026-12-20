import type { BoundHasher, Hash, Hasher, HasherContext } from "@aikirun/types/infra/hasher";

export type HasherParams = {
	/** Stored with every hash. Keep it once chosen. */
	name: string;
} & (
	| {
			/** Hashes an input. Equal inputs must get the same hash. */
			hash: (input: unknown) => string | Promise<string>;
			for?: never;
	  }
	| {
			/**
			 * Hashes an input. Equal inputs must get the same hash. The result can also carry the hashes
			 * the input has under the hasher's other keys.
			 */
			hash: (input: unknown) => Hash | Promise<Hash>;

			/**
			 * Takes a hash that `hash()` made earlier. Returns a function that hashes inputs the same way,
			 * for example with the same key, or null if that is no longer possible.
			 */
			for: (hash: string) => BoundHasher | null | Promise<BoundHasher | null>;
	  }
);

export type CreateNamedHasher = ((context: HasherContext) => Hasher) & {
	readonly hasherName: string;
};

/** Escapes colons, so the first colon in a hash always ends the name. */
function escapeName(name: string): string {
	// Escaping `%` first keeps the `%` of `%3A` from being escaped again.
	return name.replaceAll("%", "%25").replaceAll(":", "%3A");
}

/**
 * Builds a named hasher. The name is stored with every hash, so `switchHashers` can tell which
 * hasher made it.
 */
export function hasher(params: HasherParams): CreateNamedHasher {
	if (params.for === undefined) {
		const { name, hash: hashInput } = params;

		return hasher({
			name,
			hash: async (input) => {
				const hashInputResult = hashInput(input);
				return { value: hashInputResult instanceof Promise ? await hashInputResult : hashInputResult };
			},
			for: () => hashInput,
		});
	}

	const { name, hash: hashInput, for: hasherFor } = params;
	const prefix = `${escapeName(name)}:`;
	const withPrefix = (hash: string) => `${prefix}${hash}`;

	return Object.assign(
		(): Hasher => ({
			hash: async (input) => {
				const hashInputResult = hashInput(input);
				const { value, deprecatedValues, nextValues, nextValue } =
					hashInputResult instanceof Promise ? await hashInputResult : hashInputResult;

				const hashWithPrefix: Hash = { value: withPrefix(value) };
				if (deprecatedValues !== undefined) {
					hashWithPrefix.deprecatedValues = deprecatedValues.map(withPrefix);
				}
				if (nextValues !== undefined) {
					hashWithPrefix.nextValues = nextValues.map(withPrefix);
				}
				if (nextValue !== undefined) {
					hashWithPrefix.nextValue = withPrefix(nextValue);
				}
				return hashWithPrefix;
			},
			for: async (hash) => {
				if (!hash.startsWith(prefix)) {
					return null;
				}

				const hasherForResult = hasherFor(hash.slice(prefix.length));
				const boundHasher = hasherForResult instanceof Promise ? await hasherForResult : hasherForResult;
				if (boundHasher === null) {
					return null;
				}

				return async (input) => {
					const boundHashResult = boundHasher(input);
					return withPrefix(boundHashResult instanceof Promise ? await boundHashResult : boundHashResult);
				};
			},
		}),
		{ hasherName: name }
	);
}
