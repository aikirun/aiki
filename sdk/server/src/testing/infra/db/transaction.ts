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
 * Checks that `write` locks its rows in the same order as `orderedTransaction`, by running the two
 * against each other. Both want the same rows, here A, B and C, and the transaction takes A first:
 *
 *     transaction: locks A
 *     write:       starts, and has to wait for A
 *     transaction: locks B and C, then commits
 *     write:       gets its rows and finishes
 *
 * A `write` that locks in another order already holds B or C while it waits for A. Each side then
 * waits for the other, the database aborts one of them, and this function rejects.
 *
 * Returns what `write` returned.
 */
export async function writeDuringOrderedTransaction<T>(
	repos: Repositories,
	orderedTransaction: {
		takeFirstRow: (txRepos: TxRepositories) => Promise<unknown>;
		takeOtherRows: (txRepos: TxRepositories) => Promise<unknown>;
	},
	write: () => Promise<T>
): Promise<T> {
	const firstRowTaken = createBinaryLatch();
	const takeOtherRows = createBinaryLatch();
	const orderedPromise = repos.transaction(async (txRepos) => {
		await orderedTransaction.takeFirstRow(txRepos);
		firstRowTaken.signal();
		await takeOtherRows.wait();
		await orderedTransaction.takeOtherRows(txRepos);
	});
	await firstRowTaken.wait();

	const writePromise = write();
	// Gives the write time to reach the database while the first row is held.
	expect(await settleWithin(writePromise, 100)).toBe(false);

	takeOtherRows.signal();
	const [result] = await Promise.all([writePromise, orderedPromise]);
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
