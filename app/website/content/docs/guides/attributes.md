---
title: Attributes
description: Group workflow runs by names and values of your own, and search for them.
---

Attributes are names and values that you put on workflow runs. They group runs: you can search for every run with the same value, even across different workflows.

[Reference IDs](./reference-ids.md) are a separate feature, for looking up one specific run by an ID of your own.

## Define Attributes

Give each attribute a name and a type, `"string"` or `"boolean"`:

```typescript
import { attributes } from "@aikirun/workflow";

export const orderAttributes = attributes({
	paymentMethod: "string",
	reviewed: "boolean",
});
```

Before you can set these attributes on runs, you have to activate them, for example in your deploy script:

```typescript
await orderAttributes.activate(client);
```

## Limits

| | Limit |
|---|---|
| String attributes | 10 per [namespace](./iam.mdx) |
| Boolean attributes | 3 per namespace |
| Length of a string value | 256 characters |
| Length of a name | 64 characters |

A name starts with a letter, and can contain letters, digits, `_`, `-` and `.`.

## Set Attributes

Set them when you start a run:

```typescript
const handle = await orderWorkflowV1
	.with("attributes", orderAttributes.from({ paymentMethod: "card", reviewed: false }))
	.start(client, { orderId: "order-123" });
```

You can also set only some of them:

```typescript
orderAttributes.from({ paymentMethod: "card" });
```

Aiki rejects an attribute that isn't active, or whose value is too long. The run isn't created, and `start()` throws an error with the code `"ATTRIBUTES_REJECTED"`. This way, a misspelled name gives you an error instead of being saved as a new attribute.

Attributes are not encoded by your [codec](./codecs.md), so don't put secrets or personal data in them.

### Child Workflows

A child run doesn't inherit its parent's attributes. Set them when you start the child:

```typescript
await paymentWorkflowV1
	.with("attributes", orderAttributes.from({ paymentMethod: "card" }))
	.startAsChild(run, { orderId: input.orderId });
```

If Aiki rejects an attribute here, the parent run doesn't fail. It stops at this point and is retried later, which gives you time to activate the attribute or deploy a fix.

## Change Attributes

You can change a run's attributes with a [workflow handle](../core-concepts/workflows/runs-and-handles.md#workflow-handle), even after the run has finished:

```typescript
await handle.attributes.set(orderAttributes.from({ reviewed: true }));
await handle.attributes.remove(["paymentMethod"]);

const runAttributes = await handle.attributes.get();
// [{ name: "reviewed", type: "boolean", value: true }]
```

`set()` leaves the run's other attributes as they are.

If you don't have the handle, you can do the same with just the run's ID:

```typescript
await orderAttributes.run.set(client, runId, { reviewed: true });
await orderAttributes.run.remove(client, runId, ["paymentMethod"]);

const { reviewed } = await orderAttributes.run.get(client, runId);
```

## Search and Manage in the Dashboard

In the [dashboard](../installation/dashboard.mdx), you can search for runs by an attribute, change the attributes of a run, and manage your attribute names. A search matches the exact value: `card` doesn't find `Card`.

You can search by one attribute at a time. The only filter you can add to it is a status of completed, failed or cancelled.

## Retire an Attribute

Once you deactivate an attribute, it can't be set on runs anymore. Runs that already have it keep it:

```typescript
await orderAttributes.deactivate(client, "reviewed");
```

An inactive attribute still counts toward the limit. If no run has it, you can delete it:

```typescript
await orderAttributes.delete(client, "reviewed");
```
