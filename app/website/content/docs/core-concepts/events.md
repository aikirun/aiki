---
title: Events
description: Every run has a durable mailbox, so an event sent before the workflow waits for it is held.
---

Events let external systems communicate with running workflows.

Each workflow run has a durable mailbox. Sending an event drops it in the mailbox and returns; the workflow picks it up when it asks for one. The two are independent, and that is what makes events safe to use from the outside world: an event sent before the workflow reaches its `receive()` call sits in the mailbox until the workflow is ready for it.

So `receive()` has two outcomes. If the event is already in the mailbox, the workflow takes it and carries on. If not, the run moves to [`awaiting_event`](./workflows/runs-and-handles.md#states) and releases its worker until the event arrives or the timeout elapses.

## Defining Events

Define events in the workflow version using the `event()` function:

```typescript
import { event } from "@aikirun/workflow";

const orderWorkflowV1 = orderWorkflow.v("1.0.0", {
	events: {
		payment: event<{ transactionId: string; amount: number }>(),
		cancelled: event(),  // Event with no data
	},
	async handler(run, input) {
		const response = await run.events.payment.receive();
		// Process payment...
	},
});
```

Event data must be plain JSON data, like workflow inputs. See [Inputs and Outputs](./workflows/index.md#inputs-and-outputs).

## Event Schemas

For runtime validation, provide a schema:

```typescript
import { z } from "zod";

const orderWorkflowV1 = orderWorkflow.v("1.0.0", {
	events: {
		payment: event<{ transactionId: string; amount: number }>({
			schema: z.object({
				transactionId: z.string(),
				amount: z.number().positive(),
			}),
		}),
	},
	async handler(run, input) {
		// Data is validated by the sender, before it is sent
		const { data } = await run.events.payment.receive();
	},
});
```

The sender validates event data against the schema before sending it, so malformed data is rejected at its source rather than reaching the workflow. The check happens in the Aiki SDK, so an event sent without the SDK is not checked.

## Receiving Events

Call `run.events.eventName.receive()` to receive an event:

```typescript
const { data } = await run.events.payment.receive();
console.log("Payment received:", data.transactionId);
```

### With Timeout

Specify a timeout to avoid waiting indefinitely:

```typescript
const response = await run.events.payment.receive({
	timeout: { hours: 24 },
});

if (response.timeout) {
	// No payment received within 24 hours
	await cancelOrder.start(run, input);
} else {
	// Payment received
	await processPayment.start(run, { transactionId: response.data.transactionId });
}
```

Once a wait times out, that is its answer for good. The timeout is recorded like any other outcome, so the workflow never sits through the same 24 hours twice.

## Sending Events

To send an event from code that didn't start the run, such as a webhook handler, a queue consumer or another service, send it through the workflow with the run's id:

```typescript
// In the payment webhook, with the run id you saved when the order was placed
await orderWorkflowV1.events.payment.send(client, runId, {
	transactionId: "txn_abc123",
	amount: 99.99,
});
```

If you start the run with a [reference ID](../guides/reference-ids.md), such as your own order id, you don't need to save the run id at all:

```typescript
// When the order is placed
await orderWorkflowV1.with("reference.id", "order-123").start(client, { orderId: "123" });

// Later, in the payment webhook
await orderWorkflowV1.events.payment.sendByReferenceId(client, "order-123", {
	transactionId: "txn_abc123",
	amount: 99.99,
});
```

Both accept a list of ids, to send the same event to several runs, and report which runs it was sent to:

```typescript
const { sentIds, failedIds } = await orderWorkflowV1.events.payment.send(client, [firstRunId, secondRunId], {
	transactionId: "txn_abc123",
	amount: 99.99,
});
```

A run that can't take the event, such as one that doesn't exist, is listed in `failedIds`, and it is still sent to the others. With `sendByReferenceId`, a reference ID that matches no run fails the whole call, and the event is sent to no run.

When the code that started the run sends the event itself, the handle is shorter:

```typescript
const handle = await orderWorkflowV1.start(client, { orderId: "123" });

// Later, when payment is received
await handle.events.payment.send({
	transactionId: "txn_abc123",
	amount: 99.99,
});
```

The send does not need the workflow to be waiting, or even to have started executing. It needs the run to be alive: once a run has completed, failed, or been cancelled, its mailbox is closed and sending to it fails.

## Receiving Multiple Events (AND)

Use `Promise.all` to wait for multiple events. The workflow proceeds only when all events are received:

```typescript
const orderWorkflowV1 = orderWorkflow.v("1.0.0", {
	events: {
		payment: event<{ transactionId: string }>(),
		shippingConfirmation: event<{ trackingNumber: string }>(),
	},
	async handler(run, input) {
		// Wait for both payment AND shipping confirmation
		const [payment, shipping] = await Promise.all([
			run.events.payment.receive(),
			run.events.shippingConfirmation.receive(),
		]);

		// Both events received - proceed with order completion
		await completeOrder.start(run, {
			transactionId: payment.data.transactionId,
			trackingNumber: shipping.data.trackingNumber,
		});
	},
});
```

## Handling Alternative Events (OR)

To handle "either this or that" scenarios, use a discriminated union in the event data:

```typescript
type OrderUpdate =
	| { type: "approved"; by: string }
	| { type: "rejected"; by: string; reason: string };

const orderWorkflowV1 = orderWorkflow.v("1.0.0", {
	events: {
		orderUpdate: event<OrderUpdate>(),
	},
	async handler(run, input) {
		const { data } = await run.events.orderUpdate.receive();

		if (data.type === "approved") {
			await processApproval.start(run, { approvedBy: data.by });
		} else {
			await handleRejection.start(run, { reason: data.reason });
		}
	},
});
```

The sender specifies which variant:

```typescript
// Approve
await handle.events.orderUpdate.send({ type: "approved", by: "manager@example.com" });

// Or reject
await handle.events.orderUpdate.send({
	type: "rejected",
	by: "manager@example.com",
	reason: "Insufficient inventory"
});
```

## Event Deduplication

Sending the same event twice with the same reference ID adds one entry to the mailbox - the duplicate is ignored without error:

```typescript
// First send - lands in the mailbox
await handle.events.payment
	.with("reference.id", "payment-123")
	.send({ transactionId: "txn_abc" });

// Second send with same reference ID - silently ignored
await handle.events.payment
	.with("reference.id", "payment-123")
	.send({ transactionId: "txn_abc" });
```

This is useful when event sources may retry (webhooks, message queues). See the [Reference IDs Guide](../guides/reference-ids.md) for more patterns.

This reference ID belongs to the event: it tells Aiki that two sends are the same event. It is separate from the run's reference ID, which `sendByReferenceId` uses to find the run. A webhook can use both:

```typescript
await orderWorkflowV1.events.payment
	.with("reference.id", "payment-txn_abc123") // the event: ignore a retried webhook
	.sendByReferenceId(client, "order-123", { transactionId: "txn_abc123", amount: 99.99 }); // the run: this order
```

## Mailbox Order

The mailbox keeps each event name in the order the events arrived, and each `receive()` takes the next one:

```typescript
async handler(run, input) {
	const first = await run.events.update.receive();   // the first update sent
	const second = await run.events.update.receive();  // the second
	// ...
}
```

The mailbox is durable, so a wait that has been answered keeps its answer. That matters because a workflow resumes by running its handler again from the top: every wait it already passed hands back what it got the first time, the same event or the same timeout.

Event names are kept apart, so reordering waits on different events in your handler does not change what they read.

### Don't Rely on Same-Named Event Order

The mailbox order is fixed, but which of two racing senders reaches the server first is not. Two systems sending `statusUpdate` at the same moment will be read in a definite order, just not one you can predict from the outside:

```typescript
// DON'T rely on which arrives first
const first = await run.events.statusUpdate.receive();   // Which update is this?
const second = await run.events.statusUpdate.receive();  // Unpredictable!

// DO use a distinct event for each thing you are waiting for
const started = await run.events.startUpdate.receive();
const completed = await run.events.completionUpdate.receive();
```

Distinct event names never contend, so each wait reads what it was written to read.

The other way round is to keep one event name and put the ordering in the data - a step number, a status field - so the workflow can tell which update it is holding instead of trusting the order it arrived in.

## Next Steps

- **[Workflows](./workflows/index.md)** - Workflow orchestration
- **[Sleeps](./sleeps.md)** - Durable timers
- **[Reference IDs](../guides/reference-ids.md)** - Deduplication patterns
