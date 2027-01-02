import { createBinaryLatch, settleWithin } from "@aikirun/lib/async";
import { loadDatabaseProvider } from "@aikirun/lib/db";
import { expect } from "vitest";

import type { Repositories, TxRepositories } from "../../../infra/db/types";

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

/**
 * Checks that `write` locks its rows in id order, by running it against a transaction that does.
 * Both want the same rows, here 1, 2 and 3:
 *
 *     transaction: locks 1
 *     write:       starts, and has to wait for 1
 *     transaction: locks 2 and 3, then commits
 *     write:       gets its rows and finishes
 *
 * A `write` that locks in another order already holds 2 or 3 while it waits for 1. Each side then
 * waits for the other, the database aborts one of them, and this function rejects.
 *
 * Returns what `write` returned.
 */
export async function writeDuringIdOrderTransaction<T>(
	repos: Repositories,
	idOrderTransaction: {
		takeLowestIdRow: (txRepos: TxRepositories) => Promise<unknown>;
		takeOtherRows: (txRepos: TxRepositories) => Promise<unknown>;
	},
	write: () => Promise<T>
): Promise<T> {
	const lowestIdRowTaken = createBinaryLatch();
	const takeOtherRows = createBinaryLatch();
	const idOrderPromise = repos.transaction(async (txRepos) => {
		await idOrderTransaction.takeLowestIdRow(txRepos);
		lowestIdRowTaken.signal();
		await takeOtherRows.wait();
		await idOrderTransaction.takeOtherRows(txRepos);
	});
	await lowestIdRowTaken.wait();

	const writePromise = write();
	// Gives the write time to reach the database while the lowest-id row is held.
	expect(await settleWithin(writePromise, 100)).toBe(false);

	takeOtherRows.signal();
	const [result] = await Promise.all([writePromise, idOrderPromise]);
	return result;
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
