import type { AttributeType } from "@aikirun/types/attribute";
import type { Client } from "@aikirun/types/client";

export type AttributesDefinition = Record<string, AttributeType>;

export interface Attributes<Definition extends AttributesDefinition> {
	/**
	 * Makes every name in the group usable in the client's namespace. Either all of them are
	 * activated or none is: a name that already exists with another type refuses the whole group.
	 */
	activate<Context>(client: Client<Context>): Promise<void>;

	/** Stops a name from being used until it is activated again. */
	deactivate<Context>(client: Client<Context>, name: Extract<keyof Definition, string>): Promise<void>;

	/** Removes a name from the client's namespace. */
	delete<Context>(client: Client<Context>, name: Extract<keyof Definition, string>): Promise<void>;
}

/**
 * Defines a group of attributes, each with a name and a type.
 *
 * @example
 * ```typescript
 * const runAttributes = attributes({
 *   customer: "text",
 *   reviewed: "boolean",
 * });
 *
 * await runAttributes.activate(client);
 * ```
 */
export function attributes<Definition extends AttributesDefinition>(definition: Definition): Attributes<Definition> {
	return {
		activate: async (client) => {
			await client.api.attribute.activateV1({
				attributes: Object.entries(definition).map(([name, type]) => ({ name, type })),
			});
		},

		deactivate: async (client, name) => {
			await client.api.attribute.deactivateV1({ name });
		},

		delete: async (client, name) => {
			await client.api.attribute.deleteV1({ name });
		},
	};
}
