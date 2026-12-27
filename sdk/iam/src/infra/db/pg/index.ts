import { createPgHandle, type PgClient, type PgDb } from "./provider";
import { createApiKeyRepository } from "./repository/api-key-repository";
import { createNamespaceRepository } from "./repository/namespace-repository";
import { createOrganizationRepository } from "./repository/organization-repository";
import { createSessionRepository } from "./repository/session-repository";
import type { Repositories, TxRepositories } from "../types";

const createRepos = (db: PgDb): Omit<Repositories, "transaction"> => ({
	namespace: createNamespaceRepository(db),
	organization: createOrganizationRepository(db),
	session: createSessionRepository(db),
	apiKey: createApiKeyRepository(db),
});

export function createPgRepos(client: PgClient): Repositories {
	const db = createPgHandle(client);
	return {
		...createRepos(db),
		async transaction<T>(fn: (txRepos: TxRepositories) => Promise<T>): Promise<T> {
			return db.transaction(async (tx) => fn(createRepos(tx) as TxRepositories));
		},
	};
}
