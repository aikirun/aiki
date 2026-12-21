import { consoleLogger, type Logger } from "@aikirun/lib/logger";
import type { Serializable } from "@aikirun/lib/serializable";
import type { ApiClient, Client, ClientParams, EmbeddedClientParams, RemoteClientParams } from "@aikirun/types/client";
import { type CreateCodec, type CreateEncryptingCodec, isCreateEncryptingCodec } from "@aikirun/types/infra/codec";
import type { CallableHasher, CreateHasher, Hasher } from "@aikirun/types/infra/hasher";
import { INTERNAL } from "@aikirun/types/symbols";
import { ClientHasherMissingError } from "@aikirun/types/workflow/run";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";

const EMBEDDED_BASE_URL = "aiki://embedded/api";

type HasherRequiredWhenEncrypting<Encoded> =
	| { codec?: CreateCodec<Encoded> & { readonly encrypts?: never } }
	| { codec: CreateEncryptingCodec<Encoded>; hasher: CreateHasher };

/**
 * Creates an Aiki client.
 *
 * Two transports are supported:
 * - Remote: connects to the Aiki server over HTTP.
 * - Embedded: invokes the server's handler directly in-process — no network hop.
 *
 * Switching transports is a config-only change; workers and workflows are unaffected.
 *
 * @example
 * ```typescript
 * // Remote
 * const aikiClient = client({
 *   url: "http://localhost:9850",
 *   apiKey: "yourApiKey",
 * });
 *
 * // Embedded — server and client in the same process
 * const aiki = server({ db: database({ provider: "pg", url: "postgres://..." }) });
 * const aikiClient = client({ handler: aiki.handler });
 *
 * const handle = await myWorkflow.start(aikiClient, { email: "user@example.com" });
 * const result = await handle.wait({ timeout: { seconds: 60 } });
 * ```
 */
export function client<Context = null, Encoded = never>(
	params: RemoteClientParams<Context, Encoded> &
		Serializable<Encoded, "encoded"> &
		HasherRequiredWhenEncrypting<Encoded>
): Client<Context>;
export function client<Context = null, Encoded = never>(
	params: EmbeddedClientParams<Context, Encoded> &
		Serializable<Encoded, "encoded"> &
		HasherRequiredWhenEncrypting<Encoded>
): Client<Context>;
export function client<Context = null>(params: ClientParams<Context>): Client<Context> {
	if (params.codec !== undefined && isCreateEncryptingCodec(params.codec) && params.hasher === undefined) {
		throw new ClientHasherMissingError({ type: "client" });
	}

	const logger = params.logger ?? consoleLogger();
	const hasher = params.hasher ? toHasher(params.hasher({ logger }), logger) : undefined;
	const codec = params.codec?.({ logger });

	const rpcLink = isEmbeddedParams(params)
		? new RPCLink({
				url: EMBEDDED_BASE_URL,
				fetch: (request) => params.handler(request),
			})
		: new RPCLink({
				url: `${params.url}/api`,
				headers: () => (params.apiKey ? { Authorization: `Bearer ${params.apiKey}` } : {}),
			});

	// Type safety: The server package has compile-time tests (see server/contract/workflow-run/procedure.ts)
	// that ensures the contract matches WorkflowRunApi. If the contract changes, server won't compile.
	const api = createORPCClient(rpcLink) as unknown as ApiClient;

	if (isEmbeddedParams(params)) {
		logger.info("Aiki client initialized", { "aiki.transport": "embedded" });
	} else {
		logger.info("Aiki client initialized", {
			"aiki.transport": "remote",
			"aiki.url": params.url,
		});
	}

	return {
		api,
		logger,
		[INTERNAL]: {
			context: params.context,
			hasher,
			codec,
		},
	};
}

function isEmbeddedParams<Context>(params: ClientParams<Context>): params is EmbeddedClientParams<Context> {
	return "handler" in params;
}

function toHasher(hasher: Hasher | CallableHasher, logger: Logger): Hasher {
	if ("hash" in hasher) {
		return hasher;
	}

	logger.warn(
		"A callable client hasher is deprecated, and support for it will be removed in the next release; return an object with `hash` and `for` methods instead"
	);
	return {
		hash: (input) => hasher(input),
		for: (hash) => hasher.for(hash),
	};
}
