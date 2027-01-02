import { createBinaryLatch, delay, MAX_TIMER_DELAY_MS } from "@aikirun/lib/async";
import { asConfigProvider } from "@aikirun/lib/config";
import { type Logger, noopLogger } from "@aikirun/lib/logger";
import { inMemoryTimerPriorityQueue } from "@aikirun/memory";
import type { Publisher } from "@aikirun/types/infra/queue";
import { describe, expect, test } from "vitest";

import { pollingDaemon, startDaemons } from "./index";
import { defaultServerRuntimeConfig } from "../config";
import type { Repositories } from "../infra/db/types";
import { createTimerPriorityQueues, type TimerPriorityQueues } from "../infra/timer/timer-priority-queues";
import type { DaemonContext } from "../middleware/context";

describe("pollingDaemon", () => {
	interface TestDaemonConfig {
		intervalMs: number;
		label?: string;
	}

	function startPollingLoop<Deps>(
		signal: AbortSignal,
		getConfig: () => TestDaemonConfig,
		fn: (context: DaemonContext, deps: Deps, config: TestDaemonConfig) => Promise<void>,
		deps: Deps
	): Promise<void> {
		const { start } = pollingDaemon(noopLogger, signal, asConfigProvider(getConfig));
		return start(fn, "test-daemon", deps, (config) => config);
	}

	test("ticks repeatedly until the signal aborts", async () => {
		const abortController = new AbortController();
		const thirdTickReached = createBinaryLatch();
		let tickCount = 0;

		const loop = startPollingLoop(
			abortController.signal,
			() => ({ intervalMs: 0 }),
			async () => {
				tickCount++;
				if (tickCount === 3) {
					thirdTickReached.signal();
				}
			},
			{}
		);

		await thirdTickReached.wait();
		abortController.abort();
		await loop;

		expect(tickCount).toBeGreaterThanOrEqual(3);
	});

	test("passes the selected config and deps through to the tick", async () => {
		const abortController = new AbortController();
		const firstTickReached = createBinaryLatch();
		const deps = { flavor: "vanilla" };
		const seenCalls: { deps: { flavor: string }; config: TestDaemonConfig }[] = [];

		const loop = startPollingLoop(
			abortController.signal,
			() => ({ intervalMs: 3_600_000, label: "passthrough" }),
			async (_context, tickDeps, config) => {
				seenCalls.push({ deps: tickDeps, config });
				firstTickReached.signal();
			},
			deps
		);

		await firstTickReached.wait();
		abortController.abort();
		await loop;

		expect(seenCalls).toEqual([{ deps, config: { intervalMs: 3_600_000, label: "passthrough" } }]);
		expect(seenCalls[0]?.deps).toBe(deps);
	});

	test("reads config fresh on every tick", async () => {
		const abortController = new AbortController();
		const initialTickReached = createBinaryLatch();
		const updatedTickReached = createBinaryLatch();
		let label = "initial";
		const seenLabels: (string | undefined)[] = [];

		const loop = startPollingLoop(
			abortController.signal,
			() => ({ intervalMs: 0, label }),
			async (_context, _deps, config) => {
				seenLabels.push(config.label);
				if (config.label === "initial") {
					initialTickReached.signal();
				}
				if (config.label === "updated") {
					updatedTickReached.signal();
				}
			},
			{}
		);

		await initialTickReached.wait();
		label = "updated";
		await updatedTickReached.wait();
		abortController.abort();
		await loop;

		expect(Array.from(new Set(seenLabels))).toEqual(["initial", "updated"]);
	});

	test("keeps ticking after a tick that throws", async () => {
		const abortController = new AbortController();
		const recoveredTickReached = createBinaryLatch();
		let tickCount = 0;

		const loop = startPollingLoop(
			abortController.signal,
			() => ({ intervalMs: 0 }),
			async () => {
				tickCount++;
				if (tickCount === 1) {
					throw new Error("tick failure");
				}
				recoveredTickReached.signal();
			},
			{}
		);

		await recoveredTickReached.wait();
		abortController.abort();
		await loop;

		expect(tickCount).toBeGreaterThanOrEqual(2);
	});

	test("resolves promptly when aborted while waiting in the inter-tick delay", async () => {
		const abortController = new AbortController();
		const firstTickReached = createBinaryLatch();
		let tickCount = 0;

		const loop = startPollingLoop(
			abortController.signal,
			() => ({ intervalMs: 3_600_000 }),
			async () => {
				tickCount++;
				firstTickReached.signal();
			},
			{}
		);

		await firstTickReached.wait();
		abortController.abort();
		await loop;

		expect(tickCount).toBe(1);
	});

	test("waits between ticks when the interval is longer than a timer can wait", async () => {
		const abortController = new AbortController();
		const firstTickReached = createBinaryLatch();
		let tickCount = 0;

		const loop = startPollingLoop(
			abortController.signal,
			// Twice the limit: whatever the jitter, the wait is past what a timer can hold.
			() => ({ intervalMs: 2 * MAX_TIMER_DELAY_MS }),
			async () => {
				tickCount++;
				firstTickReached.signal();
			},
			{}
		);

		await firstTickReached.wait();
		// Absence check: a wait past the limit fires after 1 ms, so a second tick would land in this window.
		await delay(50);
		abortController.abort();
		await loop;

		expect(tickCount).toBe(1);
	});
});

describe("startDaemons", () => {
	function startTestDaemons(
		signal: AbortSignal,
		logger: Logger,
		deps?: { repos?: Repositories; publisher?: Publisher; timerPriorityQueues?: TimerPriorityQueues }
	): Promise<void> {
		return startDaemons(logger, {
			repos: deps?.repos ?? ({} as unknown as Repositories),
			signal,
			configProvider: asConfigProvider(() => defaultServerRuntimeConfig),
			publisher: deps?.publisher,
			timerPriorityQueues: deps?.timerPriorityQueues,
		});
	}

	// Daemons name their context on each tick via logger.child({ "aiki.daemonName" }),
	// so the child bindings are where mounted daemons become observable.
	function createDaemonNameRecordingLogger(seenDaemonNames: string[]): Logger {
		const logger: Logger = {
			...noopLogger,
			child: (bindings) => {
				const daemonName = bindings["aiki.daemonName"];
				if (typeof daemonName === "string") {
					seenDaemonNames.push(daemonName);
				}
				return logger;
			},
		};
		return logger;
	}

	const baseDaemonNames = [
		"process-imminent-scheduled-runs",
		"process-imminent-sleep-elapsed-runs",
		"process-imminent-retryable-runs",
		"process-imminent-task-retryable-runs",
		"process-imminent-fixable-runs",
		"process-imminent-event-wait-timed-out-runs",
		"process-imminent-child-run-wait-timed-out-runs",
		"process-imminent-recurring-runs",
		"recover-overdue-outbox-entries",
		"stall-aged-out-runs",
	];

	test("mounts every polling daemon on start", async () => {
		const abortController = new AbortController();
		const seenDaemonNames: string[] = [];

		const daemons = startTestDaemons(abortController.signal, createDaemonNameRecordingLogger(seenDaemonNames));

		expect(seenDaemonNames).toEqual(baseDaemonNames);

		abortController.abort();
		await daemons;
	});

	test("mounts the outbox publisher daemon when a publisher is provided", async () => {
		const abortController = new AbortController();
		const seenDaemonNames: string[] = [];

		const daemons = startTestDaemons(abortController.signal, createDaemonNameRecordingLogger(seenDaemonNames), {
			publisher: {} as unknown as Publisher,
		});

		expect(seenDaemonNames).toEqual(baseDaemonNames.concat("publish-pending-outbox-entries"));

		abortController.abort();
		await daemons;
	});

	test("mounts the due-timers consumer when a timer priority queue is provided", async () => {
		const abortController = new AbortController();
		const consumerProcessingReached = createBinaryLatch();

		const seenRunLookups: { ids: string[]; status: string }[] = [];
		const repos = {
			workflowRun: {
				listDueByIdsAndStatus: async (_context: unknown, { ids, status }: { ids: string[]; status: string }) => {
					seenRunLookups.push({ ids, status });
					consumerProcessingReached.signal();
					return [];
				},
			},
		} as unknown as Repositories;
		const timerPriorityQueues = createTimerPriorityQueues(inMemoryTimerPriorityQueue(), {
			logger: noopLogger,
			signal: abortController.signal,
		});

		const daemons = startTestDaemons(abortController.signal, noopLogger, { timerPriorityQueues, repos });

		await timerPriorityQueues.runs.add({ timers: [{ type: "scheduled", id: "timer-1", rank: 0 }], overdueRank: 0 });
		await consumerProcessingReached.wait();

		abortController.abort();
		await daemons;

		expect(seenRunLookups).toEqual([{ ids: ["timer-1"], status: "scheduled" }]);
		expect(await timerPriorityQueues.runs.peekNext()).toBeNull();
	});

	test("processes a run's due timer while due schedules are still being processed", async () => {
		const abortController = new AbortController();
		const schedulesReached = createBinaryLatch();
		const finishSchedules = createBinaryLatch();
		const runReached = createBinaryLatch();

		const repos = {
			schedule: {
				listActiveByIds: async () => {
					schedulesReached.signal();
					await finishSchedules.wait();
					return [];
				},
			},
			workflowRun: {
				listDueByIdsAndStatus: async () => {
					runReached.signal();
					return [];
				},
			},
		} as unknown as Repositories;
		const timerPriorityQueues = createTimerPriorityQueues(inMemoryTimerPriorityQueue(), {
			logger: noopLogger,
			signal: abortController.signal,
		});

		const daemons = startTestDaemons(abortController.signal, noopLogger, { timerPriorityQueues, repos });

		await timerPriorityQueues.schedules.add({
			timers: [{ type: "recurring", id: "schedule-1", rank: 0 }],
			overdueRank: 0,
		});
		await schedulesReached.wait();
		await timerPriorityQueues.runs.add({ timers: [{ type: "scheduled", id: "run-1", rank: 1 }], overdueRank: 0 });
		// Hangs if the run's timer waits for the schedules to finish.
		await runReached.wait();

		finishSchedules.signal();
		abortController.abort();
		await daemons;
	}, 2_000);

	test("resolves when the signal aborts", async () => {
		const abortController = new AbortController();

		const daemons = startTestDaemons(abortController.signal, noopLogger);

		abortController.abort();
		await daemons;
	}, 2_000);
});
