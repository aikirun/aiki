import type { Logger } from "@aikirun/lib/logger";

import type { ServerRuntimeConfigOverrides } from "./schema";

/**
 * Takes deprecated keys out of `overrides`, warning about each one that is set.
 * A deprecated key's value moves to its replacement key.
 * It is dropped when the key has no replacement or the replacement is already set.
 */
export type ConfigDeprecation = (
	overrides: ServerRuntimeConfigOverrides,
	logger: Logger
) => ServerRuntimeConfigOverrides;

export const serverRuntimeConfigDeprecations: readonly ConfigDeprecation[] = [];

/**
 * Migrates the deprecated keys in `overrides`, running each deprecation on what the previous one returned.
 *
 * Pass the overrides as the caller wrote them, so that a deprecated key can still set its replacement.
 * In a whole config every replacement has a value, at least its default, so each deprecated key is ignored.
 */
export function migrateDeprecatedConfigKeys(params: {
	overrides: ServerRuntimeConfigOverrides | undefined;
	deprecations: readonly ConfigDeprecation[];
	logger: Logger;
}): ServerRuntimeConfigOverrides | undefined {
	const { overrides, deprecations, logger } = params;
	if (overrides === undefined) {
		return overrides;
	}
	return deprecations.reduce(
		(migratedOverrides, migrateDeprecatedKey) => migrateDeprecatedKey(migratedOverrides, logger),
		overrides
	);
}
