import { noopLogger } from "@aikirun/lib/logger";
import { withFakeClient } from "@aikirun/testing/client";
import type { WorkflowRunClaimReadyRequestV1 } from "@aikirun/types/api/workflow-run";
import type { ApiClient } from "@aikirun/types/client";
import type { SubscriberContext } from "@aikirun/types/infra/queue";
import type { WorkflowMeta, WorkflowName, WorkflowVersionId } from "@aikirun/types/workflow";
import { describe, expect, test } from "vitest";

import { httpSubscriber } from "./subscriber";

const buildWorkflow = (index: number): WorkflowMeta => ({
	source: "user",
	name: `workflow-${index}` as WorkflowName,
	versionId: "v1" as WorkflowVersionId,
});

const subscriberContext = (api: ApiClient, workflowCount: number, poolCount: number): SubscriberContext => ({
	api,
	workerId: "worker-1",
	workflows: [buildWorkflow(0), ...Array.from({ length: workflowCount - 1 }, (_, index) => buildWorkflow(index + 1))],
	pools: poolCount === 0 ? undefined : Array.from({ length: poolCount }, (_, index) => `pool-${index}`),
	logger: noopLogger,
	signal: new AbortController().signal,
});

const listQueues = ({ workflows, pools }: Pick<WorkflowRunClaimReadyRequestV1, "workflows" | "pools">): string[] =>
	workflows.flatMap(({ name }) => (pools ?? ["no pool"]).map((pool) => `${name} in ${pool}`));

describe("httpSubscriber getReadyRuns", () => {
	test("asks for at most 100 runs in one request", () =>
		withFakeClient(async (client) => {
			client.api.workflowRun.claimReadyV1
				.once(expect.objectContaining({ limit: 99 }), { runs: [] })
				.once(expect.objectContaining({ limit: 100 }), { runs: [] });
			const subscriber = httpSubscriber()(subscriberContext(client.api, 1, 0));

			await subscriber.getReadyRuns(99);
			await subscriber.getReadyRuns(101);
		}));

	for (const { workflowCount, poolCount, queueCountByRequest } of [
		{ workflowCount: 50, poolCount: 0, queueCountByRequest: [50] },
		{ workflowCount: 60, poolCount: 0, queueCountByRequest: [50, 10] },
		{ workflowCount: 30, poolCount: 5, queueCountByRequest: [50, 50, 50] },
		{ workflowCount: 2, poolCount: 80, queueCountByRequest: [50, 50, 30, 30] },
	]) {
		test(`asks for every queue of ${workflowCount} workflows and ${poolCount} pools once, in requests of ${queueCountByRequest.join(", ")} queues`, () =>
			withFakeClient(async (client) => {
				const { claimReadyV1 } = client.api.workflowRun;
				for (const _ of queueCountByRequest) {
					claimReadyV1.once(expect.anything(), { runs: [] });
				}
				const context = subscriberContext(client.api, workflowCount, poolCount);

				await httpSubscriber()(context).getReadyRuns(10);

				const queuesByRequest = claimReadyV1.mock.calls.map(([request]) => listQueues(request));
				expect(queuesByRequest.map((queues) => queues.length)).toEqual(queueCountByRequest);
				expect(queuesByRequest.flat().sort()).toEqual(listQueues(context).sort());
			}));
	}

	test("asks each request only for the slots still free, until none are", () =>
		withFakeClient(async (client) => {
			client.api.workflowRun.claimReadyV1
				.once(expect.objectContaining({ limit: 3 }), { runs: [{ id: "run-1" }, { id: "run-2" }] })
				.once(expect.objectContaining({ limit: 1 }), { runs: [{ id: "run-3" }] });
			// 150 workflows take three requests, so the third is the one left out.
			const subscriber = httpSubscriber()(subscriberContext(client.api, 150, 0));

			expect(await subscriber.getReadyRuns(3)).toEqual([
				{ data: { id: "run-1" } },
				{ data: { id: "run-2" } },
				{ data: { id: "run-3" } },
			]);
		}));

	for (const { workflowCount, poolCount } of [
		{ workflowCount: 60, poolCount: 0 },
		{ workflowCount: 60, poolCount: 1 },
		{ workflowCount: 1, poolCount: 60 },
	]) {
		test(`gives every queue of ${workflowCount} workflows and ${poolCount} pools a turn when the first request always fills the slots`, () =>
			withFakeClient(async (client) => {
				const { claimReadyV1 } = client.api.workflowRun;
				const context = subscriberContext(client.api, workflowCount, poolCount);
				const subscriber = httpSubscriber()(context);

				// The order is random. Each call leaves out 10 of the 60 queues, so the chance of one being left out
				// of all 200 is 1 in 6^200.
				for (let i = 0; i < 200; i++) {
					claimReadyV1.once(expect.anything(), { runs: [{ id: "run-1" }] });
					await subscriber.getReadyRuns(1);
				}

				const requestedQueues = new Set(claimReadyV1.mock.calls.flatMap(([request]) => listQueues(request)));
				expect([...requestedQueues].sort()).toEqual(listQueues(context).sort());
			}));
	}

	test("returns the runs already claimed when a later request fails", () =>
		withFakeClient(async (client) => {
			client.api.workflowRun.claimReadyV1
				.once(expect.anything(), { runs: [{ id: "run-1" }] })
				.rejectsOnce(expect.anything(), new Error("server unavailable"));
			const subscriber = httpSubscriber()(subscriberContext(client.api, 60, 0));

			expect(await subscriber.getReadyRuns(10)).toEqual([{ data: { id: "run-1" } }]);
		}));

	test("rejects when a request fails before any run is claimed", () =>
		withFakeClient(async (client) => {
			const requestError = new Error("server unavailable");
			client.api.workflowRun.claimReadyV1
				.once(expect.anything(), { runs: [] })
				.rejectsOnce(expect.anything(), requestError);
			const subscriber = httpSubscriber()(subscriberContext(client.api, 60, 0));

			await expect(subscriber.getReadyRuns(10)).rejects.toBe(requestError);
		}));
});
