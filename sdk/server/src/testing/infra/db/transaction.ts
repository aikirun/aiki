import { createBinaryLatch } from "@aikirun/lib/async";
import { loadDatabaseProvider } from "@aikirun/lib/db";

import type { Repositories } from "../../../infra/db/types";

/**
 * Whether two write transactions can be open at once. SQLite has one writer at a time, so a
 * transaction there starts only once the open one has ended.
 */
export function allowsConcurrentWriteTransactions(): boolean {
	const provider = loadDatabaseProvider();
	switch (provider) {
		case "sqlite":
			return false;
		case "pg":
			return true;
		// case "mysql":
		// 	return true;
		default:
			return provider satisfies never;
	}
}

export function holdTransactionsOpen(repos: Repositories) {
	const workDone = createBinaryLatch();
	const commit = createBinaryLatch();
	const heldRepos: Repositories = {
		...repos,
		transaction: (fn) =>
			repos.transaction(async (txRepos) => {
				const result = await fn(txRepos);
				workDone.signal();
				await commit.wait();
				return result;
			}),
	};
	return { repos: heldRepos, workDone, commit };
}
