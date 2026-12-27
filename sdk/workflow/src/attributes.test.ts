import { withFakeClient } from "@aikirun/testing/client";
import type { Client } from "@aikirun/types/client";
import { describe, expect, expectTypeOf, test } from "vitest";

import { attributes } from "./attributes";
import type { WorkflowRunHandle } from "./run/handle/workflow-run";
import { workflow } from "./workflow";

const orderAttributes = attributes({ customer: "string", reviewed: "boolean" });

describe("attributes", () => {
	test("activate sends the whole group as a list", () =>
		withFakeClient(async (client) => {
			client.api.attribute.activateV1.once({
				attributes: [
					{ name: "customer", type: "string" },
					{ name: "reviewed", type: "boolean" },
				],
			});

			await orderAttributes.activate(client);
		}));

	test("deactivate sends the name", () =>
		withFakeClient(async (client) => {
			client.api.attribute.deactivateV1.once({ name: "customer" });

			await orderAttributes.deactivate(client, "customer");
		}));

	test("delete sends the name", () =>
		withFakeClient(async (client) => {
			client.api.attribute.deleteV1.once({ name: "customer" });

			await orderAttributes.delete(client, "customer");
		}));

	test("run.set sends the given values and leaves out undefined ones", () =>
		withFakeClient(async (client) => {
			client.api.workflowRun.setAttributesV1.once({ id: "run-1", attributes: [{ name: "reviewed", value: false }] });

			await orderAttributes.run.set(client, "run-1", { customer: undefined, reviewed: false });
		}));

	test("from leaves out undefined values", () => {
		expect(orderAttributes.from({ customer: undefined, reviewed: true })).toEqual(
			orderAttributes.from({ reviewed: true })
		);
		expect(orderAttributes.from({ customer: "abc" })).not.toEqual(orderAttributes.from({}));
	});

	test("run.remove sends the names of the attributes", () =>
		withFakeClient(async (client) => {
			client.api.workflowRun.removeAttributesV1.once({ id: "run-1", names: ["customer"] });

			await orderAttributes.run.remove(client, "run-1", ["customer"]);
		}));

	test("run.get returns the attributes in the group that the run has", () =>
		withFakeClient(async (client) => {
			client.api.workflowRun.getAttributesV1.once(
				{ id: "run-1" },
				{
					attributes: [
						{ name: "customer", type: "string", value: "abc" },
						{ name: "region", type: "string", value: "eu" },
					],
				}
			);

			const values = await orderAttributes.run.get(client, "run-1");

			expect(values).toEqual({ customer: "abc" });
			expectTypeOf(values.customer).toEqualTypeOf<string | undefined>();
			expectTypeOf(values.reviewed).toEqualTypeOf<boolean | undefined>();
		}));

	test("run.get throws when an attribute has another type in the namespace than in the group", () =>
		withFakeClient(async (client) => {
			client.api.workflowRun.getAttributesV1.once(
				{ id: "run-1" },
				{ attributes: [{ name: "customer", type: "boolean", value: true }] }
			);

			await expect(orderAttributes.run.get(client, "run-1")).rejects.toThrow(
				"Attribute customer is boolean, but the group defines it as string"
			);
		}));

	test("deactivate and delete accept only names in the group", () => {
		expectTypeOf<Parameters<typeof orderAttributes.deactivate>[1]>().toEqualTypeOf<"customer" | "reviewed">();
		expectTypeOf<Parameters<typeof orderAttributes.delete>[1]>().toEqualTypeOf<"customer" | "reviewed">();
	});
});

// Compile-time guarantees, never executed. Each `@ts-expect-error` fails the build if its error stops
// being reported.
async function _onlyCheckedValuesAreAccepted(client: Client<null>, handle: WorkflowRunHandle<unknown, null>) {
	const orderV1 = workflow({ name: "order" }).v("1.0.0", { handler: async () => {} });

	// @ts-expect-error custmer is not in the group
	orderAttributes.from({ custmer: "abc" });
	// @ts-expect-error customer is a string
	orderAttributes.from({ customer: true });
	// @ts-expect-error not made by from
	orderV1.with("attributes", { customer: "abc" });
	// @ts-expect-error not made by from
	await handle.attributes.set({ customer: "abc" });
	// @ts-expect-error reviewed is boolean
	await orderAttributes.run.set(client, "run-1", { reviewed: "yes" });
	// @ts-expect-error custmer is not in the group
	await orderAttributes.run.remove(client, "run-1", ["custmer"]);
}
