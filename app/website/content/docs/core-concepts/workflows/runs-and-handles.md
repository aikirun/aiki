---
title: Runs and Handles
description: The states a run can be in, and how to interact with a run through its handle.
---

A workflow run is an instance of a workflow execution. It is always in one of the states below.

## States

- `scheduled` - Scheduled for future execution
- `queued` - Queued, waiting to be picked up by a worker
- `running` - Currently executing
- `paused` - Paused by user
- `sleeping` - Waiting for a sleep duration to elapse
- `awaiting_event` - Waiting for an external event
- `awaiting_retry` - The workflow attempt failed and is backing off before the next attempt
- `awaiting_task_retry` - A task in the run is backing off before its next attempt; the run releases its worker until the task is due
- `awaiting_child_workflow` - Waiting for a child workflow to complete
- `stalled` - Given up after sitting undelivered too long; recoverable by requeue (see [Stalled Runs](../../architecture/stalled-runs.md))
- `completed` - Finished successfully
- `failed` - Encountered a non-retryable error or exhausted all retries
- `cancelled` - Cancelled by user

## Workflow Handle

A handle is a reference to a workflow run that lets you interact with it from outside the workflow - check its status, wait for completion, send events, or control execution.

The handle returned from `.start()` provides:

| Property/Method | Description |
|-----------------|-------------|
| `run` | The workflow run data (id, state, input, output, etc.) |
| `events` | Send events to the workflow |
| `attributes` | Set, remove and get the run's [attributes](../../guides/attributes.md) |
| `refresh()` | Refresh run data from the server |
| `wait()` | Wait for a terminal status (`completed`, `failed`, `cancelled`) |
| `cancel(explanation?)` | Cancel the workflow run |
| `pause()` | Pause a run that is `scheduled`, `queued` or `running`; rejected in any other state |
| `resume()` | Resume a paused workflow |
| `wakeup()` | Wake a sleeping workflow |

## Waiting for the Run to Finish

The `wait()` method resolves when the run reaches any terminal status; the state says
which one. With a timeout, the result can also report that the timeout elapsed:

```typescript
const result = await handle.wait({ timeout: { minutes: 5 } });

if (!result.success) {
	console.log("Timed out waiting for the run");
} else if (result.state.status === "completed") {
	console.log("Output:", result.state.output);
} else {
	console.log("Ended with:", result.state.status);
}
```

## Controlling Workflow Execution

```typescript
// Pause a running workflow
await handle.pause();

// Resume a paused workflow
await handle.resume();

// Cancel a workflow
await handle.cancel("User requested cancellation");
```

## Cancelling a Run

Any run that has not finished can be cancelled, whether it is queued, running, paused, sleeping or waiting. Cancelling does four things:

- The run moves to `cancelled`, and a caller in `wait()` gets that state.
- Its unfinished tasks are discarded and a sleep in progress ends. See [Tasks](../tasks.md).
- Its child workflows are cancelled, and their children after them. A system workflow does this, so it happens shortly after the cancel, once a worker picks that workflow up.
- A parent waiting on the run gets `cancelled` as the child's state.

Cancelling does not interrupt code that is already running. A task handler in progress runs to its end, but its result is not recorded: the worker's next write to the server is rejected, and the worker stops executing the run.
