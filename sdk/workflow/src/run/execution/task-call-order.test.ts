import { describe, expect, test } from "vitest";

import { createTaskCallOrderTracker } from "./task-call-order";

describe("createTaskCallOrderTracker", () => {
	test("returns undefined from waitForPrevious for the first ticket and after prior tickets release", () => {
		const claim = createTaskCallOrderTracker(0);

		const firstTicket = claim();
		expect(firstTicket.waitForPrevious()).toBeUndefined();
		firstTicket.release();

		const secondTicket = claim();
		expect(secondTicket.waitForPrevious()).toBeUndefined();
		secondTicket.release();
	});

	test("blocks a later ticket until the earlier ticket releases", async () => {
		const claim = createTaskCallOrderTracker(0);

		const firstTicket = claim();
		const secondTicket = claim();

		const waitPromise = secondTicket.waitForPrevious();
		expect(waitPromise).toBeDefined();
		expect(secondTicket.waitForPrevious()).toBe(waitPromise);

		let secondResumed = false;
		const awaited = waitPromise?.then(() => {
			secondResumed = true;
		});

		await Promise.resolve();
		expect(secondResumed).toBe(false);

		firstTicket.release();
		await awaited;
		expect(secondResumed).toBe(true);
		expect(secondTicket.waitForPrevious()).toBeUndefined();
	});

	test("keeps a later ticket waiting when an intermediate ticket releases before an earlier one", async () => {
		const claim = createTaskCallOrderTracker(0);

		const firstTicket = claim();
		const secondTicket = claim();
		const thirdTicket = claim();

		secondTicket.release();

		const thirdWait = thirdTicket.waitForPrevious();
		expect(thirdWait).toBeDefined();

		let thirdResumed = false;
		const awaited = thirdWait?.then(() => {
			thirdResumed = true;
		});

		await Promise.resolve();
		expect(thirdResumed).toBe(false);

		firstTicket.release();
		await awaited;
		expect(thirdResumed).toBe(true);
		expect(thirdTicket.waitForPrevious()).toBeUndefined();
		thirdTicket.release();
	});

	test("resolves waitForPrevious when earlier tickets released out of order before waiting", async () => {
		const claim = createTaskCallOrderTracker(0);

		const firstTicket = claim();
		const secondTicket = claim();
		const thirdTicket = claim();

		secondTicket.release();
		firstTicket.release();

		await thirdTicket.waitForPrevious();
		expect(thirdTicket.waitForPrevious()).toBeUndefined();
		thirdTicket.release();
	});

	test("treats repeated release calls as idempotent", async () => {
		const claim = createTaskCallOrderTracker(0);

		const firstTicket = claim();
		const secondTicket = claim();
		const thirdTicket = claim();

		secondTicket.release();
		secondTicket.release();

		const thirdWait = thirdTicket.waitForPrevious();
		expect(thirdWait).toBeDefined();

		firstTicket.release();
		firstTicket.release();

		await expect(thirdWait).resolves.toBeUndefined();
		thirdTicket.release();
		thirdTicket.release();
	});

	test("assigns strictly increasing ordinals and caches the ordinal per ticket", () => {
		const claim = createTaskCallOrderTracker(5);

		const firstTicket = claim();
		expect(firstTicket.claimOrdinal()).toBe(5);
		expect(firstTicket.claimOrdinal()).toBe(5);
		firstTicket.release();

		const secondTicket = claim();
		secondTicket.release();

		const thirdTicket = claim();
		expect(thirdTicket.claimOrdinal()).toBe(6);
		thirdTicket.release();
	});

	test("returns undefined from claimOrdinal when initialOrdinal is omitted", () => {
		const claim = createTaskCallOrderTracker();

		const ticket = claim();
		expect(ticket.claimOrdinal()).toBeUndefined();
		ticket.release();
	});

	test("handles a long cascade of early-released tickets iteratively", async () => {
		const claim = createTaskCallOrderTracker(0);
		const firstTicket = claim();

		const middleCount = 20_000;
		for (let i = 0; i < middleCount; i++) {
			const middleTicket = claim();
			middleTicket.release();
		}

		const lastTicket = claim();
		const lastWait = lastTicket.waitForPrevious();
		expect(lastWait).toBeDefined();

		firstTicket.release();
		await expect(lastWait).resolves.toBeUndefined();
		lastTicket.release();
	});
});
