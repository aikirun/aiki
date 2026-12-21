import { asConfigProvider, type CreateConfigProvider, dynamicConfigProvider } from "@aikirun/lib/config";
import { merge } from "@aikirun/lib/object";

import { defaultServerRuntimeConfig } from "./defaults";
import {
	type ConfigDeprecation,
	migrateDeprecatedConfigKeys,
	serverRuntimeConfigDeprecations,
} from "./deprecated-config";
import type { ServerRuntimeConfig, ServerRuntimeConfigOverrides } from "./schema";

/**
 * Config fixed at startup. Pass `overrides` to change any setting; omit them for
 * the defaults.
 */
export function staticRuntimeConfigProvider(
	overrides?: ServerRuntimeConfigOverrides
): CreateConfigProvider<ServerRuntimeConfig> {
	return staticRuntimeConfigProviderWithDeprecations({ overrides, deprecations: serverRuntimeConfigDeprecations });
}

export function staticRuntimeConfigProviderWithDeprecations(params: {
	overrides: ServerRuntimeConfigOverrides | undefined;
	deprecations: readonly ConfigDeprecation[];
}): CreateConfigProvider<ServerRuntimeConfig> {
	const { overrides, deprecations } = params;
	return ({ logger }) => {
		const config = merge(defaultServerRuntimeConfig, migrateDeprecatedConfigKeys({ overrides, deprecations, logger }));
		return asConfigProvider(() => config);
	};
}

interface DynamicRuntimeConfigProviderParams {
	initial?: ServerRuntimeConfigOverrides;
	refresh: () => ServerRuntimeConfigOverrides | Promise<ServerRuntimeConfigOverrides>;
	refreshIntervalMs: number;
}

/**
 * Config that reloads on a timer, letting an operator retune a running server
 * without redeploying. The server starts on defaults with `initial` overrides applied.
 * `refresh` returns overrides too, and each refresh applies them on top of `initial`,
 * so a setting that `refresh` stops returning goes back to its `initial` or default value.
 * Every refresh runs in the background, and a failed refresh keeps the current snapshot.
 */
export function dynamicRuntimeConfigProvider(
	params: DynamicRuntimeConfigProviderParams
): CreateConfigProvider<ServerRuntimeConfig> {
	return dynamicRuntimeConfigProviderWithDeprecations({ ...params, deprecations: serverRuntimeConfigDeprecations });
}

export function dynamicRuntimeConfigProviderWithDeprecations(
	params: DynamicRuntimeConfigProviderParams & { deprecations: readonly ConfigDeprecation[] }
): CreateConfigProvider<ServerRuntimeConfig> {
	const { deprecations } = params;
	return (context) => {
		const { logger } = context;
		const initialConfig = merge(
			defaultServerRuntimeConfig,
			migrateDeprecatedConfigKeys({ overrides: params.initial, deprecations, logger })
		);
		return dynamicConfigProvider({
			initial: initialConfig,
			refresh: params.refresh,
			applyOverrides: (overrides) =>
				merge(initialConfig, migrateDeprecatedConfigKeys({ overrides, deprecations, logger })),
			refreshIntervalMs: params.refreshIntervalMs,
		})(context);
	};
}
