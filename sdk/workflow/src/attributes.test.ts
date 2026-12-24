import { withFakeClient } from "@aikirun/testing/client";
import { describe, expectTypeOf, test } from "vitest";

import { attributes } from "./attributes";

const runAttributes = attributes({ customer: "text", reviewed: "boolean" });

describe("attributes", () => {
	test("activate sends the whole group as a list", () =>
		withFakeClient(async (client) => {
			client.api.attribute.activateV1.once({
				attributes: [
					{ name: "customer", type: "text" },
					{ name: "reviewed", type: "boolean" },
				],
			});

			await runAttributes.activate(client);
		}));

	test("deactivate sends the name", () =>
		withFakeClient(async (client) => {
			client.api.attribute.deactivateV1.once({ name: "customer" });

			await runAttributes.deactivate(client, "customer");
		}));

	test("delete sends the name", () =>
		withFakeClient(async (client) => {
			client.api.attribute.deleteV1.once({ name: "customer" });

			await runAttributes.delete(client, "customer");
		}));

	test("deactivate and delete accept only names in the group", () => {
		expectTypeOf<Parameters<typeof runAttributes.deactivate>[1]>().toEqualTypeOf<"customer" | "reviewed">();
		expectTypeOf<Parameters<typeof runAttributes.delete>[1]>().toEqualTypeOf<"customer" | "reviewed">();
	});
});
