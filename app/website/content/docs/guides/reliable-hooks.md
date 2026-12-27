---
title: Reliable Hooks
description: Run durable follow-up work after a workflow completes, fails or is cancelled.
---

To trigger a reliable hook after a workflow completes or fails or is cancelled, wrap both the main workflow and the hook in a parent workflow.

## The Pattern

```typescript
const orderWithHooks = workflow({ name: "order-with-hooks" });

const orderWithHooksV1 = orderWithHooks.v("1.0.0", {
	async handler(run, input: { orderId: string }) {
		// Run main workflow and wait for it to finish
		const childHandle = await orderWorkflowV1.startAsChild(run, input);
		const { state: childState } = await childHandle.wait();

		// Run the hook if the order completed
		if (childState.status === "completed") {
			await notificationWorkflowV1.startAsChild(run, {
				orderId: input.orderId,
			});
		}

		return childState;
	},
});
```

The `if` decides when the hook runs. Check for `failed` or `cancelled` to run it on those instead, or leave the `if` out to run it every time. Either way, the hook is guaranteed to be called even if the server crashes and restarts.

## Next Steps

- **[Child Workflows](../core-concepts/workflows/child-workflows.md)** - Start workflows from a workflow
