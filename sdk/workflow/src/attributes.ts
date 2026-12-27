import type { AttributeEntry, AttributeType, AttributeValue, AttributeValueByType } from "@aikirun/types/attribute";
import type { Client } from "@aikirun/types/client";
import { INTERNAL } from "@aikirun/types/symbols";

type AttributeValueByName<Types extends Record<string, AttributeType>> = {
	[Name in keyof Types]?: AttributeValueByType[Types[Name]] | undefined;
};

/** Attributes and their values, made by {@link AttributeGroup.from}. */
export interface AttributeGroupEntries {
	[INTERNAL]: {
		entries: AttributeEntry[];
	};
}

export interface AttributeGroup<Types extends Record<string, AttributeType>> {
	/**
	 * Gives values to attributes in the group. TypeScript checks that each attribute is in the group
	 * and that its value has the right type. An attribute whose value is `undefined` is left out.
	 *
	 * @example
	 * ```typescript
	 * await orderV1
	 *   .with("attributes", orderAttributes.from({ paymentMethod: "card" }))
	 *   .start(client, input);
	 * ```
	 */
	from(attributes: AttributeValueByName<Types>): AttributeGroupEntries;

	run: {
		/**
		 * Sets attributes on a run. An attribute the run already has gets the new value. The run's other
		 * attributes do not change. An attribute whose value is `undefined` is ignored, not removed.
		 */
		set: <Context>(client: Client<Context>, runId: string, attributes: AttributeValueByName<Types>) => Promise<void>;

		/**
		 * Removes attributes from a run. An attribute the run does not have is ignored. Throws if an
		 * attribute does not exist in the client's namespace.
		 */
		remove: <Context>(client: Client<Context>, runId: string, names: Extract<keyof Types, string>[]) => Promise<void>;

		/**
		 * Returns the run's attributes that are in this group. Throws if one of them has a
		 * different type in the client's namespace than in the group.
		 */
		get: <Context>(client: Client<Context>, runId: string) => Promise<AttributeValueByName<Types>>;
	};

	/**
	 * Activates every attribute in the group, so that runs in the client's namespace can have them.
	 * If any of them already exists with a different type, this throws and activates none of them.
	 */
	activate<Context>(client: Client<Context>): Promise<void>;

	/**
	 * Deactivates an attribute: it cannot be set on a run until it is activated again. Runs that
	 * already have it keep it.
	 */
	deactivate<Context>(client: Client<Context>, name: Extract<keyof Types, string>): Promise<void>;

	/** Deletes an attribute from the client's namespace. Throws if any run has it, even a finished run. */
	delete<Context>(client: Client<Context>, name: Extract<keyof Types, string>): Promise<void>;
}

/**
 * Defines a group of attributes, each with a name and a type.
 *
 * @example
 * ```typescript
 * const orderAttributes = attributes({
 *   paymentMethod: "string",
 *   reviewed: "boolean",
 * });
 *
 * await orderAttributes.activate(client);
 * ```
 */
export function attributes<Types extends Record<string, AttributeType>>(types: Types): AttributeGroup<Types> {
	return {
		from: (attributes) => ({ [INTERNAL]: { entries: toAttributeEntries(attributes) } }),

		run: {
			set: async (client, runId, attributes) => {
				await client.api.workflowRun.setAttributesV1({ id: runId, attributes: toAttributeEntries(attributes) });
			},

			remove: async (client, runId, names) => {
				await client.api.workflowRun.removeAttributesV1({ id: runId, names });
			},

			get: async (client, runId) => {
				const { attributes: runAttributes } = await client.api.workflowRun.getAttributesV1({ id: runId });
				const valueByName: Record<string, AttributeValue> = {};
				for (const { name, type, value } of runAttributes) {
					if (!Object.hasOwn(types, name)) {
						continue;
					}
					const definedType = types[name];
					if (type !== definedType) {
						throw new Error(`Attribute ${name} is ${type}, but the group defines it as ${definedType}`);
					}
					valueByName[name] = value;
				}
				return valueByName as AttributeValueByName<Types>;
			},
		},

		activate: async (client) => {
			await client.api.attribute.activateV1({
				attributes: Object.entries(types).map(([name, type]) => ({ name, type })),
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

function toAttributeEntries(attributes: Record<string, AttributeValue | undefined>): AttributeEntry[] {
	const entries: AttributeEntry[] = [];
	for (const [name, value] of Object.entries(attributes)) {
		if (value !== undefined) {
			entries.push({ name, value });
		}
	}
	return entries;
}
