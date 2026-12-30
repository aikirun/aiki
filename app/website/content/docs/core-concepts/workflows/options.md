---
title: Options
description: Route a run to a worker pool, delay its start, or give it a priority.
---

Options change how a workflow is run: which [workers](../workers.md) pick it up, when it starts, and what happens when it fails.

## Setting Options

`with()` sets one option and returns a copy, leaving the original untouched. Chain it to set several:

```typescript
const configured = orderWorkflowV1
	.with("pool", "tenant-acme")
	.with("retry", { type: "exponential", maxAttempts: 3, baseDelayMs: 1000 });
```

The paths are type checked string literals (with auto-complete in your editor). `with()` takes only paths that exist on the options, and will only compile if the provided value matches the type at that path:

```typescript
orderWorkflowV1.with("reference.id", "order-123");   // ✅︎
orderWorkflowV1.with("reference.di", "order-123");   // ❌ compile error, no such option
orderWorkflowV1.with("reference.id", 123);           // ❌ compile error, reference.id must be a string
```

Look at what each option answers and they fall into two groups.

`retry` answers "if this fails, try three more times". `pool` answers "run on this kind of workers". `priority` answers "when several runs are due at the same instant, this one goes first". Answers like those fit any run — the one you start now, or one that goes next Tuesday. Set one and you get back something you can go on starting as often as you like.

`reference` answers "this particular run is order-123" - a second run cannot be referenced as order-123. `delay` answers "execute this particular run five minutes from now" - scheduled runs are triggered on a pre-configured cadence. Both are about one particular run — which one it is, when it goes. Set one and you get back a single start — you can `start()` it, and that is all.

The difference is important because some things make or execute many runs out of one workflow: a [schedule](../schedules.md) fires a run every tick, a worker executes whatever runs turn up. Hand either of them a single start and it will not compile:

```typescript
const oneOff = orderWorkflowV1.with("reference.id", "order-123");
const hourlySync = schedule({ type: "interval", every: { hours: 1 } });

await oneOff.start(client, { orderId: "123" });        // ✅︎ fine
await hourlySync.activate(client, oneOff);             // ❌ does not compile
worker({ workflows: [oneOff] });                       // ❌ does not compile
```

## Worker Pools

Route workflows to a named worker pool when only part of your fleet should execute them — a fleet with special hardware, a fleet dedicated to one tenant, or a regional deployment:

```typescript
const handle = await orderWorkflowV1
	.with("pool", "tenant-acme")
	.start(client, { orderId: "123" });
```

Workers must be configured to serve the same pool. A workflow routed to `"tenant-acme"` will only be picked up by workers with `pools: ["tenant-acme"]` in their configuration. See **[Workers](../workers.md)** for worker-side setup.

## Delayed Start

Hold a run back before it becomes due:

```typescript
const handle = await orderWorkflowV1
	.with("delay", { seconds: 30 })
	.start(client, { orderId: "123" });
```

The delay is counted from the moment the run is created. Until it is due the run sits in `scheduled`; after that it dispatches like any other run.

A duration names its units — `days`, `hours`, `minutes`, `seconds`, `milliseconds` — and you can combine them: `{ hours: 1, minutes: 30 }`. Set at least one field.

A delay moves one run. To start a run on a repeating cadence, use a **[Schedule](../schedules.md)** instead.

## Priority

When many runs become due at the same instant — a burst of starts, schedules firing on the same tick — priority decides who dispatches first:

```typescript
const handle = await orderWorkflowV1
	.with("priority", 2)
	.start(client, { orderId: "123" });
```

Priority is an integer from 0 (highest) to 9 (lowest), defaulting to 5. It follows the run through its whole life: a wakeup after a sleep, a retry, or an event resumption dispatches with the same priority as the original start. Child workflows inherit their parent's priority unless they set their own.

Priority only decides between runs of the same workflow version and pool that are due at the same millisecond. If one of them is due earlier, it goes first, whatever its priority. To change when a run becomes due, use `delay`.

A worker that runs several workflows takes turns between them, whatever the priority of their runs. That way, a workflow with many runs waiting doesn't hold up the others.
