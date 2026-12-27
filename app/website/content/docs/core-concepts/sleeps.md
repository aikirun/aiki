---
title: Sleeps
description: Durable timers that survive restarts and deploys, and hold no process while they wait.
---

Sleeps pause workflow execution for a specified duration. Unlike regular `setTimeout`, Aiki sleeps are durable - they survive worker restarts, deployments, and even server reboots.

## Using Sleeps

Call `run.sleep()` with a duration:

```typescript
const orderWorkflowV1 = orderWorkflow.v("1.0.0", {
	async handler(run, input) {
		await processOrder.start(run, input);

		// Wait 24 hours before sending follow-up
		await run.sleep({ hours: 24 });

		await sendFollowUpEmail.start(run, { orderId: input.orderId });
	},
});
```

### Duration Formats

A duration is an object naming its units:

```typescript
await run.sleep({ days: 7 });
await run.sleep({ hours: 1, minutes: 30 });
await run.sleep({ seconds: 30 });
await run.sleep({ milliseconds: 5000 });
```

Available fields: `days`, `hours`, `minutes`, `seconds`, `milliseconds`. Set at least one.

The fields are added up into one total, in milliseconds. That total must be a whole number: `{ hours: 1.5 }` is fine, `{ milliseconds: 0.5 }` is not. It must also be more than zero and at most 10 years (3,650 days). A sleep with an invalid duration fails the run at once, with no retry.

## How Sleeps Work

When a workflow calls `run.sleep()`:

1. The workflow suspends and releases the worker
2. The server records the sleep with its wake time
3. When the duration elapses, the server reschedules the workflow for execution

This means sleeping workflows don't consume worker resources. You can have thousands of workflows sleeping for days without impacting system capacity.

## Waking Early

You can wake a sleeping workflow before its duration elapses using the handle:

```typescript
// From outside the workflow
await handle.wakeup();
```

Inside the workflow, check if the sleep was cancelled:

```typescript
const result = await run.sleep({ hours: 48 });

if (result.cancelled) {
	// Woken early - payment received
	await processPayment.start(run, input);
} else {
	// Full duration elapsed - payment timeout
	await cancelOrder.start(run, input);
}
```

## Sleeps on Replay

When a workflow resumes after sleeping, it replays from the beginning. Aiki matches each `run.sleep()` call to a sleep the run recorded, by its duration. A call takes the next recorded sleep with the same duration, so the calls in a loop each find their own:

```typescript
// This loop sleeps 3 times (30 seconds each, 90 seconds total)
for (let i = 0; i < 3; i++) {
	await run.sleep({ seconds: 30 });
	await retryOperation.start(run, input);
}
```

During replay, the 1st call takes the 1st recorded 30-second sleep, the 2nd call takes the 2nd, and so on. This way the workflow resumes at the correct loop iteration.

A call whose duration matches no recorded sleep, while recorded sleeps or tasks are still waiting to be replayed, fails the run with a non-determinism error. So changing the duration of a sleep that running workflows have already recorded is unsafe. See [Refactoring Workflows](../guides/refactoring-workflows.md#changing-sleep-durations).

## Next Steps

- **[Workflows](./workflows/index.md)** - Workflow orchestration
- **[Refactoring Workflows](../guides/refactoring-workflows.md)** - Which sleep changes are safe while runs are in flight
