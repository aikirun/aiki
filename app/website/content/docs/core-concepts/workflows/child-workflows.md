---
title: Child Workflows
description: Start workflows from a workflow, wait for their results, and run several at the same time.
---

Workflows can start other workflows as children. By default, child workflows run in a fire-and-forget manner - the parent continues without waiting.

A child is a workflow run of its own, delivered to whichever worker picks it up. That is the difference from a [task](../tasks.md), which runs inline on the parent's own worker: children are how work spreads across your fleet and how several branches make progress at the same time.

## Starting a Child Workflow

```typescript
const parentWorkflowV1 = parentWorkflow.v("1.0.0", {
	async handler(run, input) {
		// Fire and forget - parent continues immediately
		await childWorkflowV1.startAsChild(run, { userId: input.userId });

		// Parent continues without waiting for child
		await doOtherWork.start(run, input);
	},
});
```

## Waiting for Child Completion

To wait for a child workflow to finish, call `wait()` on the child handle. The wait
resolves when the child reaches any terminal status (`completed`, `failed`, or
`cancelled`), and the result carries the state the child ended in:

```typescript
const parentWorkflowV1 = parentWorkflow.v("1.0.0", {
	async handler(run, input) {
		const childHandle = await childWorkflowV1.startAsChild(run, { userId: input.userId });

		// Parent suspends until the child finishes
		const { state: childState } = await childHandle.wait();

		if (childState.status === "completed") {
			return { childOutput: childState.output };
		} else {
			throw new Error(`Child ended ${childState.status}`);
		}
	},
});
```

You can also wait with a timeout:

```typescript
const result = await childHandle.wait({
	timeout: { hours: 1 },
});

if (!result.success) {
	// Child didn't finish within 1 hour
}
```

Like sleeps and events, child workflow waits have an internal queue. On replay, if the parent already waited for a child to complete, the cached result is returned immediately instead of waiting again.

## Parallel Child Workflows

Start multiple child workflows and wait for all of them using `Promise.all`:

```typescript
const parentWorkflowV1 = parentWorkflow.v("1.0.0", {
	async handler(run, input) {
		// Start all child workflows
		const [userHandle, orderHandle, notifyHandle] = await Promise.all([
			processUserV1.startAsChild(run, { userId: input.userId }),
			processOrderV1.startAsChild(run, { orderId: input.orderId }),
			sendNotificationV1.startAsChild(run, { userId: input.userId }),
		]);

		// Wait for all to finish
		const [userResult, orderResult, notifyResult] = await Promise.all([
			userHandle.wait(),
			orderHandle.wait(),
			notifyHandle.wait(),
		]);

		return {
			user: userResult.state.output,
			order: orderResult.state.output,
		};
	},
});
```

## Reference IDs for Child Workflows

Use reference IDs to ensure idempotent child workflow creation:

```typescript
const childHandle = await childWorkflowV1
	.with("reference.id", `process-user-${input.userId}`)
	.startAsChild(run, { userId: input.userId });
```

Without a reference ID, every call starts a new child. When the parent replays, each call is matched by its input to the child it started before, so replay does not start that child again.

## Conflict Policies

When starting a child workflow multiple times with the same reference ID but different inputs, Aiki provides two conflict policies:

```typescript
// Default: "error" - fails the parent workflow
const childHandle = await childWorkflowV1
	.with("reference.id", "unique-id")
	.startAsChild(run, input);

// Alternative: "return_existing" - returns the existing child run
const childHandle = await childWorkflowV1
	.with("reference", { id: "unique-id", conflictPolicy: "return_existing" })
	.startAsChild(run, input);
```

| Policy | Behavior |
|--------|----------|
| `"error"` (default) | Fails the parent workflow if reference ID exists with different inputs |
| `"return_existing"` | Returns the existing child workflow run |
