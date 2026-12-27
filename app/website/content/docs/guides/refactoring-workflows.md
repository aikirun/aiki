---
title: Refactoring Workflows
description: What you can safely change in a workflow that already has runs in flight.
---

This guide is about refactoring workflow versions while it has in-flight runs. If no runs exist, you can change your code freely - these concerns only arise when running workflows replay with new code.

> As a caveat; when in doubt, instead of refacotoring, upgrade the workflow by creating a new version via `workflow.v()`.

Aiki's content-addressable design allows you to safely refactor running workflows while preserving safety guarantees in ways that would cause determinism errors in other durable execution platforms. This guide explains what changes are safe and what to watch out for.

## How Aiki Differs

Traditional durable execution systems like Temporal require strict determinism; any change to workflow code can cause replay errors. Aiki takes a different approach:

- **Tasks are identified by name + input hash** (content-addressable), never by position in an execution log
- **Each address maps to an ordered queue of recorded results, not a single value.** Calling the same task with the same input twice records two entries, replayed in order
- **Already-recorded tasks return their cached result** regardless of the order the code reaches them
- **New tasks can be appended** after all previously-recorded entries have been consumed
- **Non-determinism detection** catches unsafe changes before new tasks execute

This gives you flexibility to evolve your workflows without breaking running executions. For the full technical details, see [Content-Addressed Memoization](../architecture/cam.md).

## The Non-Determinism Rule

Whether a refactoring operation is safe depends on one rule:

> When the runtime encounters a task with no remaining memoized result — either a brand-new address, or an existing address whose recorded results have all been consumed — it checks whether unconsumed entries remain in the **manifest**, the list of tasks, child workflows and sleeps the previous execution recorded. If they do, it errors immediately — before the new task executes.

In other words: a new task can only execute when all previously-recorded entries have been consumed. This single rule determines whether reordering, removal, appending, and insertion are safe.

This rule governs **child-workflow starts** too. They are recorded in the manifest alongside tasks and addressed the same way, so everything this guide says about tasks applies equally to starting a child workflow.

It governs **sleeps** as well. A sleep is recorded in the manifest, and its address is its duration. A sleep call takes the next recorded sleep with the same duration. If there is none while entries remain unconsumed, the run fails, as it would at a task.

**Event waits are not manifest entries.** Each event has its own per-name queue, and encountering a new event wait *suspends* the workflow rather than executing work — so the wait on its own never trips the check, even when task entries remain unconsumed. Event *data* is a different matter: once it flows into a task's input it becomes part of that task's address, so any divergence in how it's used is caught at that task. See [Adding Event Waits](#adding-event-waits).

## Safe Refactoring Operations

### Reordering Tasks

You can change the order of tasks that are all in the manifest. Content addressing means each task is identified by its name and input, not its position:

```typescript
async handler(run, input) {
	// Both tasks complete before the workflow suspends
	await taskA.start(run, input);
	await taskB.start(run, input);
	await run.events.goAhead.receive(); // Workflow suspends here
	// ...
}

// Refactored — swapped order
async handler(run, input) {
	await taskB.start(run, input);  // In manifest → returns cached result
	await taskA.start(run, input);  // In manifest → returns cached result
	await run.events.goAhead.receive();
	// ...
}
```

Both tasks are in the manifest (both completed before the workflow suspended). The order they're consumed doesn't matter — each address resolves to the same memoized result independently.

### Appending New Tasks

You can append new tasks after all previously-recorded tasks have been consumed:

```typescript
async handler(run, input) {
	await taskA.start(run, input);
	await run.events.goAhead.receive(); // Workflow suspends here
	// ...
}

// Refactored — appended taskB after the suspension point
async handler(run, input) {
	await taskA.start(run, input);     // In manifest → returns cached result
	await run.events.goAhead.receive();
	await taskB.start(run, input);     // All manifest entries consumed → executes fresh
}
```

When `taskB` is encountered, `taskA` has already been consumed — no unconsumed entries remain, so the new task executes safely.

**Important:** Inserting a new task *before* unconsumed entries is not safe. See [Inserting Tasks](#inserting-tasks) below.

### Removing Tasks

You can remove a task from your workflow when the remaining tasks are all in the manifest. The removed task's entry stays unconsumed but no new tasks are executed, so the non-determinism rule is not triggered:

```typescript
async handler(run, input) {
	await taskA.start(run, input);
	await taskB.start(run, input);
	await run.events.goAhead.receive(); // Workflow suspends here
	// ...
}

// Refactored — removed taskA
async handler(run, input) {
	await taskB.start(run, input);    // In manifest → returns cached result
	await run.events.goAhead.receive();
	// taskA's entry is unconsumed, but no new tasks encountered → safe
}
```

**Removal is only safe when every task in the refactored code is already in the manifest.** If a task after the removal point hasn't executed yet, it becomes a new address encountered while the removed task's entry is unconsumed — triggering a non-determinism error:

```typescript
async handler(run, input) {
	await taskA.start(run, input);
	await run.events.goAhead.receive(); // Workflow suspends here — only taskA is in the manifest
	await taskB.start(run, input);
}

// Refactored — removed taskA
async handler(run, input) {
	await run.events.goAhead.receive();
	await taskB.start(run, input);
	// taskB is a new address, taskA is unconsumed → NON-DETERMINISM ERROR
}
```

### Reordering Event Waits

Each event type has its own internal queue, so you can reorder event waits:

```typescript
// Original workflow
async handler(run, input) {
	const approval = await run.events.approval.receive();
	const payment = await run.events.payment.receive();
	// Process order...
}

// Refactored - reordered waits
async handler(run, input) {
	const payment = await run.events.payment.receive();   // Reads from payment queue
	const approval = await run.events.approval.receive(); // Reads from approval queue
	// Process order...
}
```

### Adding Event Waits

You can add new event waits to a workflow. They wait for new events to arrive:

```typescript
// Original workflow
async handler(run, input) {
	await processOrder.start(run, input);
}

// Refactored with new event wait
async handler(run, input) {
	const approval = await run.events.managerApproval.receive(); // Waits for new event
	await processOrder.start(run, input);
}
```

The wait itself never trips the divergence check — it performs no work, it just suspends until the event arrives, and the wait is not a manifest entry. Here `processOrder` still receives the same `input`, so its address is unchanged and it replays from cache.

The event's *data*, though, is not outside determinism. The moment you feed `approval` into a task's input, it becomes part of that task's address. If that task was already recorded under a different input, its address changes and you get a non-determinism error at that task — the same as any other [input change](#changing-task-inputs). So adding an event wait is safe only when it doesn't alter a downstream task's input.

### Reordering Sleeps

You can change the order of sleeps that are all in the manifest. A sleep is identified by its duration, not its position:

```typescript
async handler(run, input) {
	// Both sleeps finish before the workflow suspends
	await run.sleep({ minutes: 5 });
	await run.sleep({ hours: 1 });
	await run.events.goAhead.receive(); // Workflow suspends here
	// ...
}

// Refactored — swapped order
async handler(run, input) {
	await run.sleep({ hours: 1 });   // In manifest → returns at once
	await run.sleep({ minutes: 5 }); // In manifest → returns at once
	await run.events.goAhead.receive();
	// ...
}
```

**Reordering is only safe when every sleep involved is already in the manifest.** A sleep the run has not reached yet cannot move ahead of one it recorded:

```typescript
async handler(run, input) {
	await run.sleep({ minutes: 5 }); // Workflow is sleeping here
	await run.sleep({ hours: 1 });
	await processOrder.start(run, input);
}

// Refactored while sleeping — swapped order
async handler(run, input) {
	await run.sleep({ hours: 1 });   // No recorded 1-hour sleep, the 5-minute sleep is unconsumed → NON-DETERMINISM ERROR
	await run.sleep({ minutes: 5 });
	await processOrder.start(run, input);
}
```

## Unsafe Operations (Non-Determinism Errors)

The following changes cause a non-determinism error on replay. When the runtime encounters a task or sleep with no remaining recorded entry — a new address, or one whose recorded entries are all consumed — while unconsumed entries remain from the previous execution, it errors immediately, before the new task executes or the new sleep starts. This prevents silent data corruption.

### Inserting Tasks

Inserting a new task before previously-recorded tasks have been consumed triggers a non-determinism error:

```typescript
// Original workflow ran and completed tasks A and B
async handler(run, input) {
	await taskA.start(run, input);
	await taskB.start(run, input);
}

// Inserting task C between A and B — NON-DETERMINISM ERROR
async handler(run, input) {
	await taskA.start(run, input);  // Returns cached result
	await taskC.start(run, input);  // New address, but taskB is unconsumed → error
	await taskB.start(run, input);
}
```

To add new work, either append after all existing tasks or create a new workflow version.

### Changing Task Inputs

Changing a task's input changes the hash, producing a new address. The old address goes unconsumed:

```typescript
// Original
async handler(run, input) {
	await processOrder.start(run, { orderId: input.orderId, discount: 0 });
}

// Changed input — NON-DETERMINISM ERROR
async handler(run, input) {
	await processOrder.start(run, { orderId: input.orderId, discount: 0.1 });
	// New address (different hash), old address unconsumed → error
}
```

### Changing Task Names

Renaming a task changes the address. The old name's entry goes unconsumed:

```typescript
// Original
const processOrder = task({ name: "process-order", ... });

// Renamed — NON-DETERMINISM ERROR
const processOrder = task({ name: "handle-order", ... });
// "process-order" entry unconsumed, "handle-order" is a new address → error
```

### Changing Sleep Durations

A sleep's address is its duration, so changing the duration of a sleep a run has recorded is like changing a task's input. On replay, the call asks for a duration the run has no record of, while the recorded sleep is still unconsumed:

```typescript
// Original: workflow is sleeping for 1 hour
async handler(run, input) {
	await processOrder.start(run, input);
	await run.sleep({ hours: 1 });
	await sendShippingUpdate.start(run, input);
}

// Refactored while sleeping — NON-DETERMINISM ERROR
async handler(run, input) {
	await processOrder.start(run, input);       // Returns cached result
	await run.sleep({ hours: 1, minutes: 30 }); // No recorded 1h30m sleep, the 1-hour sleep is unconsumed → error
	await sendShippingUpdate.start(run, input);
}
```

Runs that have not reached the sleep yet are not affected: they record the new duration. To change the duration for runs that have already recorded the sleep, create a new workflow version.

## What to Watch Out For

### Tasks with Side Effects

Non-determinism detection prevents accidental re-execution from input or name changes. But tasks may still execute multiple times due to retries, restarts, or network issues. Tasks that interact with external systems should be idempotent:
- Charge credit cards
- Send emails or notifications
- Write to external databases
- Call third-party APIs

Use [idempotency patterns](./determinism.md#task-idempotency) to protect against this.

### Changing Task or Child-Workflow Output Shapes

Cached results preserve the old output shape. If you change what a task or child-worlfow returns, running workflows will still receive the old cached data.

```typescript
// Original: fetchUser returns { email: "..." }
const fetchUser = task({
	name: "fetch-user",
	handler(input: { userId: string }) {
		const user = db.users.find(input.userId);
		return { email: user.email };
	},
});

// Workflow runs, task executes, result cached: { email: "user@example.com" }
```

Later, you refactor the task to return a different shape:

```typescript
// Refactored: now returns { emailAddress: "..." }
const fetchUser = task({
	name: "fetch-user",
	handler(input: { userId: string }) {
		const user = db.users.find(input.userId);
		return { emailAddress: user.email };  // Changed field name
	},
});

// On replay: cached result still has OLD shape { email: "..." }
async handler(run, input) {
	const user = await fetchUser.start(run, { userId: input.userId });
	// user.emailAddress is undefined - cached result has "email" not "emailAddress"
	await sendEmail.start(run, { to: user.emailAddress });
}
```

**Workflows have the same issue** - their outputs are also frozen in cache.

#### Solutions

1. **Make backwards-compatible changes only** - Add new fields instead of renaming or removing existing ones. This is the safest approach.

2. **Create a new workflow version** - If you need to change a task's output shape, create a new workflow version. Each workflow version has its own cache namespace, so existing runs continue with the old shape while new runs use the new shape. This is the only thing that protects an in-flight run: a cached result is replayed exactly as it was recorded, and an output schema will not catch the mismatch, because it validates a handler's return value and never a replayed one.

3. **Use discriminated unions for output versioning** - Include a version discriminator in your output type:
   ```typescript
   type UserV1 = { version: 1; email: string };
   type UserV2 = { version: 2; emailAddress: string };
   type UserOutput = UserV1 | UserV2;
   ```
   Your workflow code can then handle both shapes based on the version field.

4. **Wait for running workflows to complete** - Deploy the output shape change only after all in-flight workflows finish. This avoids the mismatch entirely, but isn't always practical for long-running workflows.

> **Future consideration:** Upcasting (transforming old cached data to new shapes at read time) may be added if there's demand for it.

### Conditional Logic Changes

Changing conditional logic can cause non-determinism errors when the new code path introduces tasks that weren't in the original execution:

```typescript
// Original - only premium users get discount
async handler(run, input) {
	if (input.isPremium) {
		await applyDiscount.start(run, input);
	}
	await processOrder.start(run, input);
}

// Changed - now all users get discount
async handler(run, input) {
	await applyDiscount.start(run, input); // New address for non-premium runs → non-determinism error
	await processOrder.start(run, input);
}
```

For non-premium runs, `applyDiscount` was never recorded. It's a new address encountered while `processOrder` is still unconsumed — the runtime errors. For premium runs, `applyDiscount` already exists in the manifest and replays normally.

### Same-Named Events

Events with the same name share a queue, and each wait takes the next event in it. But events come from external systems, so the order is inherently unpredictable.

Two different external processes might trigger the same event type simultaneously. Your workflow code should never rely on the order of same-named events:

```typescript
// DON'T rely on order - external systems may send events in any order
async handler(run, input) {
	const first = await run.events.statusUpdate.receive();   // Which update comes first?
	const second = await run.events.statusUpdate.receive();  // Unpredictable!
}

// DO use different event types when order matters
async handler(run, input) {
	const started = await run.events.startUpdate.receive();
	const completed = await run.events.completionUpdate.receive();
}
```

This is a design principle, not just a refactoring concern. Even without any code changes, external event ordering is non-deterministic.

## Best Practices

1. **Test with replays** - Before deploying refactored workflows, test that replays work as expected

2. **Use idempotency for side effects** - Protect external operations with idempotency keys

3. **Keep task names stable** - Renaming tasks in long-running workflows causes non-determinism errors

4. **Keep task inputs stable** - Changing inputs produces a new address and causes non-determinism errors

5. **Keep sleep durations stable** - A sleep's duration is its address, so changing a recorded one causes non-determinism errors

6. **Append, don't insert** - New tasks are safe only after all previous tasks have been consumed

7. **Prefer determinism** - While Aiki is flexible, deterministic workflows are still easier to reason about

## Summary

Aiki's content-addressable design enforces determinism while allowing structural flexibility that positional replay systems cannot. All safety depends on one rule: a new task can only execute when no unconsumed manifest entries remain. This makes reordering safe (same entries consumed in different order), appending safe (all entries consumed before the new task), and removal safe (fewer entries consumed, nothing new executed). Inserting tasks before unconsumed entries, changing task inputs, renaming tasks, and changing the duration of a recorded sleep all trigger non-determinism errors — the runtime catches these before any new task executes.

When in doubt, create a new workflow version.

## Next Steps

- **[Versioning](../core-concepts/workflows/versioning.md)** - Publish a new version instead of changing one in place
- **[Crash Recovery (CAM)](../architecture/cam.md)** - How replay finds recorded results, in full
