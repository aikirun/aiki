---
title: Retry Strategies
description: Choose between never, fixed, exponential and jittered backoff, per task and per workflow.
---

Aiki provides automatic retry capabilities for both tasks and workflows. This guide helps you choose the right retry strategy for your use case.

Retries are off by default. Like an ordinary function, a task or workflow with no `retry` fails the first time its handler throws.

`retry` is only for errors your code throws. If a worker crashes or loses its connection to the server, Aiki runs the unfinished work again regardless of what `retry` says, and this doesn't use up an attempt.

## Available Strategies

### Never (Default)

No automatic retries. The task or workflow fails immediately on error.

```typescript
retry: { type: "never" }
```

**Use when:**
- Operations that shouldn't be retried (e.g., user input validation)
- Operations that are unsafe to repeat once they have failed. An attempt interrupted by a crash still runs again, so `never` does not mean a task runs at most once.
- You want manual control over retry logic

### Fixed

Retries with a constant delay between attempts.

```typescript
retry: {
	type: "fixed",
	maxAttempts: 3,
	delayMs: 1000, // 1 second between retries
}
```

**Use when:**
- Simple retry scenarios
- Internal service calls with predictable recovery times
- Operations where timing isn't critical

### Exponential

Retries with increasing delays (e.g., 1s, 2s, 4s, 8s...).

```typescript
retry: {
	type: "exponential",
	maxAttempts: 5,
	baseDelayMs: 1000,    // Start with 1 second
	factor: 2,            // Double each time (default)
	maxDelayMs: 30000,    // Cap at 30 seconds (optional)
}
```

**Use when:**
- External API calls that may be rate-limited
- Network operations with transient failures
- Services that need time to recover

### Jittered

Exponential backoff with randomization to prevent thundering herd problems. Each delay is a random value between 0 and the exponential delay for that attempt.

```typescript
retry: {
	type: "jittered",
	maxAttempts: 5,
	baseDelayMs: 1000,
	factor: 2,            // Double the upper bound each time (default)
	maxDelayMs: 30000,    // Cap at 30 seconds (optional)
}
```

**Use when:**
- High-concurrency scenarios where many workflows might retry simultaneously
- Shared external resources (databases, APIs)
- Preventing synchronized retry storms

## Task vs Workflow Retry

Both tasks and workflows support retry configuration, but they serve different purposes:

### Task Retry

Retries a single unit of work within a workflow.

```typescript
const sendNotification = task({
	name: "send-notification",
	handler(input) {
		return notificationService.send(input);
	},
	retry: {
		type: "exponential",
		maxAttempts: 3,
		baseDelayMs: 1000,
	},
});
```

- Retries only the failed task
- Other completed tasks in the workflow are not re-executed
- Good for isolating failures in specific operations

### Workflow Retry

Retries the entire workflow from where it failed.

```typescript
const orderWorkflowV1 = orderWorkflow.v("1.0.0", {
	handler(run, input) {
		// ...
	},
	retry: {
		type: "exponential",
		maxAttempts: 3,
		baseDelayMs: 5000,
	},
});
```

- Retries from the point of failure (completed tasks are skipped)
- Useful when the workflow itself has logic that might fail
- Catches errors not handled by individual tasks

## Idempotency

**Tasks should be idempotent, even without `retry`.** If a worker crashes mid-task, or a task finishes but its result never reaches the server, the task runs again. Running it more than once should have the same effect as running it once.

Use idempotency keys for operations that have side effects:

```typescript
const chargeCard = task({
	name: "charge-card",
	handler(input) {
		return paymentProvider.charge({
			amount: input.amount,
			idempotencyKey: input.transactionId, // Prevents duplicate charges
		});
	},
	retry: { type: "exponential", maxAttempts: 3, baseDelayMs: 1000 },
});
```

See the [Determinism Guide](./determinism.md) for more on writing reliable workflows and tasks.

## Next Steps

- **[Tasks](../core-concepts/tasks.md)** - Task configuration and execution
- **[Workflows](../core-concepts/workflows/index.md)** - Workflow orchestration
- **[Determinism](./determinism.md)** - Workflow determinism and task idempotency
