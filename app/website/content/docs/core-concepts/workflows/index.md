---
title: Defining Workflows
description: Create a workflow, start it, validate its input and output, and set up automatic retries.
---

A workflow is a recipe for a business process - it defines the steps needed to complete an operation. Workflows in Aiki are durable, versioned, and can contain complex logic.

## Creating a Workflow

Workflows are created in two steps:

1. **Create the workflow definition** with a name
2. **Add versions** with implementation logic

```typescript
import { workflow } from "@aikirun/workflow";

// Step 1: Create workflow definition
const orderWorkflow = workflow({
	name: "order-processing",
});

// Step 2: Create a version
const orderWorkflowV1 = orderWorkflow.v("1.0.0", {
	async handler(run, input: { orderId: string; amount: number }) {
		// Your workflow logic here
		const validation = await validateOrder.start(run, input);
		const payment = await processPayment.start(run, {
			orderId: validation.orderId,
			amount: input.amount,
		});

		return { success: true, orderId: validation.orderId };
	},
});
```

## Starting Workflows

Start a run with the version's `.start()` method and a [client](../client.mdx):

```typescript
const handle = await orderWorkflowV1.start(client, {
	orderId: "123",
	amount: 50,
});

// Access run data
console.log("Started:", handle.run.id);
console.log("Status:", handle.run.state.status);

// Wait for the run to finish
const result = await handle.wait();
if (result.state.status === "completed") {
	console.log("Output:", result.state.output);
} else {
	console.log("Ended with:", result.state.status);
}
```

The run is executed by a [worker](../workers.md), so one has to be running for it to finish.

The handle can also pause, resume and cancel the run. See [Runs and Handles](./runs-and-handles.md).

Use reference IDs for idempotent workflow starts:

```typescript
const handle = await orderWorkflowV1
	.with("reference.id", "order-123")
	.start(client, { orderId: "123", amount: 50 });
```

With a reference ID, calling `start()` again with the same input returns the existing run. If the input differs, the default behavior throws an error. Use `conflictPolicy: "return_existing"` to return the existing run regardless of input differences. See the [Reference IDs guide](../../guides/reference-ids.md) for more details.

## How a Workflow Runs

A run's handler can execute more than once. When a run resumes, for example after a sleep or after its worker failed, a worker executes the handler again from the top. This is **replay**. Each task, sleep, event or child workflow that finished in an earlier execution returns its recorded result at once, so the handler reaches the point where the run stopped without doing that work twice.

Because the handler runs again, it has to take the same path each time. Work with side effects, and anything whose result can change between runs, goes in a [task](../tasks.md). See [Determinism](../../guides/determinism.md).

## Inputs and Outputs

Aiki stores workflow inputs and outputs, task inputs and outputs, and event data as JSON. So they must be plain JSON data: strings, numbers, booleans, `null`, arrays, and plain objects.

Anything else is a compile error, and the error names the field:

```typescript
const fetchOrder = task({
	name: "fetch-order",
	async handler(orderId: string) {
		return { orderId, placedAt: new Date() };
	},
});
// error: ... '{ "Aiki: not serializable": "output.placedAt is Date" }'
```

The same applies to `Map`, `Set`, `bigint`, class instances, and functions.

`NaN` and `Infinity` compile, because TypeScript types them as `number`, but JSON can't hold them, so Aiki stores them as `null`. This applies to inputs, outputs and event data alike.

## Schema Validation

Define schemas to validate workflow input and output:

```typescript
import { z } from "zod";

const orderWorkflowV1 = orderWorkflow.v("1.0.0", {
	schema: {
		input: z.object({
			orderId: z.string(),
			items: z.array(z.string()),
		}),
		output: z.object({
			success: z.boolean(),
			total: z.number(),
		}),
	},
	async handler(run, input) {
		// ...
		return { success: true, total: 100 };
	},
});
```

Schemas work with any validation library that implements [Standard Schema](https://standardschema.dev/) (Zod, Valibot, ArkType, etc.).

**Why use output schemas?** The output schema checks what the handler returns, at the moment it returns it, so a run cannot record a result that does not match its declared shape. It runs when the workflow executes, not when a parent reads a recorded result - a child that completed before you changed the shape hands back what it recorded. See [Refactoring Workflows](../../guides/refactoring-workflows.md#changing-task-or-child-workflow-output-shapes).

## Workflow Retry

A workflow is not retried by default: if its handler throws, the run fails. Set `retry` to have Aiki try it again:

```typescript
const orderWorkflowV1 = orderWorkflow.v("1.0.0", {
	async handler(run, input: { orderId: string }) {
		// Workflow logic...
	},
	retry: {
		type: "exponential",
		maxAttempts: 3,
		baseDelayMs: 5000,
	},
});
```

When a workflow attempt fails — an unhandled error, or a task that has run out of its own retries — Aiki retries it based on your retry strategy. Between attempts the run sits in [`awaiting_retry`](./runs-and-handles.md#states).

A task backing off between its own attempts is a different state. The run is suspended in `awaiting_task_retry` and releases its worker until the task is due, and the workflow's own attempt count is untouched. See [Task States](../tasks.md#task-states).

For detailed guidance on retry strategies, see the **[Retry Strategies Guide](../../guides/retry-strategies.md)**.

## Next Steps

- **[Runs and Handles](./runs-and-handles.md)** - Check on a run, wait for it, pause it or cancel it
- **[Options](./options.md)** - Set a worker pool, a delay or a priority
- **[Child Workflows](./child-workflows.md)** - Start workflows from a workflow
- **[Versioning](./versioning.md)** - Change a workflow while old runs are still in flight
- **[Tasks](../tasks.md)** - Learn about task execution
- **[Determinism](../../guides/determinism.md)** - Write reliable workflows
