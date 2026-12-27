# Changelog

All notable changes to Aiki packages are documented here. All `@aikirun/*` packages share the same version number and are released together.

## 0.49.0

Workflow runs can have attributes, and the dashboard can search for runs by them. Two server migrations ship with this release.

### Upgrading

- **Stop the server before you migrate, and upgrade it before the workers.** A 0.48.0 server doesn't work with the migrated database, and a 0.49.0 worker can fail runs on a 0.48.0 server.

  1. Stop the server.
  2. Apply the migrations.

     ```bash
     npx aiki-server migrate apply
     # or, with the aiki binary
     aiki migrate apply --package server
     ```

  3. Start the new server, then upgrade the workers.

### Breaking Changes

- **A run's `eventWaits` and `childWorkflowRunWaits` are replaced.** Use `eventsOrWaitTimeouts`, `terminalChildWorkflowRunSignals` and `childWorkflowRunWaitTimeouts`. The `EventWait` type is now `EventInfo` and `EventWaitTimeout`, and its `status` (`"received"` or `"timeout"`) is now `type` (`"event"` or `"timeout"`).

### New Features

- **Workflow runs can be grouped with attributes.** Define them with `attributes()`, activate them in a namespace with `activate()`, and set them when you start a run or later.
- **You can check that an `aiki` binary was built by Aiki's release workflow.** The archives are now signed, starting with this release. Run this with the GitHub CLI on the archive you downloaded:

  ```bash
  gh attestation verify aiki-linux-x64.tar.gz --repo aikirun/aiki
  ```

### Web UI

- **Runs can be searched by attributes, and attributes can be managed from the dashboard.**

## 0.48.0

The `aiki` binary is now a much smaller download, and `run.sleep()` only takes a duration. Four server migrations ship with this release.

### Upgrading

- **Stop the server before you migrate.** Once the migrations are applied, a 0.47.0 server no longer works with the database. Workers can be upgraded before or after the server.

  1. Stop the server.
  2. Apply the migrations. On Postgres they take longer the more run history you have.

     ```bash
     npx aiki-server migrate apply
     # or, with the aiki binary
     aiki migrate apply --package server
     ```

  3. Start the new server.

### Breaking Changes

- **`run.sleep(name, duration)` is removed.** Use `run.sleep(duration)`.
- **The `aiki` binary is now published as a `.tar.gz`.** The uncompressed files are gone, so scripts that download them need the new URL. The macOS download drops from 94 MB to about 42 MB.

## 0.47.0

Sleeps are now checked on replay the way tasks are, matched by their duration, and `run.sleep()` takes just a duration. Everything 0.46.0 deprecated is removed. One server migration ships with this release.

### Upgrading

- **Stop the workers and the server before you migrate.** A 0.46.0 worker on the new server sleeps again every time its run is picked up, and a 0.47.0 worker can't put a run to sleep on a 0.46.0 server.

  1. Stop the workers, then the server.
  2. Apply the migrations: `0050` on Postgres, `0007` on SQLite. IAM has none.

     ```bash
     npx aiki-server migrate apply
     # or, with the aiki binary
     aiki migrate apply --package server
     ```

     The migration won't apply while an unfinished run has a sleep from before 0.46.0 that was never picked up again. Go back to 0.46.0 until those runs have been picked up: requeue the stalled ones and resume the paused ones, or cancel them.

  3. Start the new server, then the new workers.

### Breaking Changes

- **Sleeps are checked on replay, like tasks.** Changing the duration of a sleep a run has recorded fails the run with `NonDeterminismError`, and so can moving, adding or removing one.
- **A run's `sleeps` are grouped by duration in milliseconds instead of by name.** Its sleeping state no longer has `sleepName`.
- **Everything 0.46.0 deprecated is removed.** That's event `wait()` and `receivedAt`, hashers that are functions, `nextValue`, `handler.cache`, `maxOccurrencesPerSchedule` and `NamedCreateCodec`. 0.46.0's Deprecations say what to use instead.

### Deprecations

- **`run.sleep(name, duration)` is now `run.sleep(duration)`.** The name is ignored, and the next release removes this form.

### Web UI

- **The run page shows each sleep by its duration.**

## 0.46.0

Payloads can be encrypted with `encryption()`, a workflow or task can have its own codec, and `switchHashers()` changes the input hasher on a running app. One command creates the quick start project, and the `aiki` binary now serves the dashboard. A crashed worker's run is picked up in half the time. Workflows take events with `receive()`. Four server migrations ship with this release.

### Upgrading

- **Stop the workers and the server before you migrate.** Once the migrations are applied, a 0.45 server can't create runs. A 0.45 worker on the new server can fail a run that finished a sleep before the upgrade, and a 0.46 worker can't keep its claim on a run with a 0.45 server.

  1. Stop the workers, then the server.
  2. Apply the migrations: `0046` to `0049` on Postgres, `0003` to `0006` on SQLite. IAM has none.

     ```bash
     npx aiki-server migrate apply
     # or, with the aiki binary
     aiki migrate apply --package server
     ```

  3. Start the new server, then the new workers.

- **Stay on 0.46.0 until the runs that slept before it have been picked up again.** 0.46.0 saves how long each sleep asked for, but a sleep from before 0.46.0 only gets this when a worker picks up its run again. The next release's migration needs it for every run that hasn't finished, and won't apply without it.

### Breaking Changes

- **`refresh` in the dynamic config helpers returns only the settings you change.** This applies to `dynamicRuntimeConfigProvider` and `dynamicWorkerConfigProvider`. `refresh` no longer receives the current config, and a setting it stops returning goes back to its `initial` or default value.

  ```typescript
  // Before
  async refresh(current) {
    return { ...current, maxConcurrentWorkflowRuns: await configService.workerConcurrency() };
  }

  // After
  async refresh() {
    return { maxConcurrentWorkflowRuns: await configService.workerConcurrency() };
  }
  ```

### Deprecations

These keep working in this release, and the next one removes them.

- **`run.events.<name>.wait()` is now `receive()`, and `receivedAt` is now `sentAt`.** The value was always the time the event was sent. The types follow, for example `EventWaiter` is now `EventReceiver`.

  ```typescript
  // Before
  const { data, receivedAt } = await run.events.payment.wait();

  // After
  const { data, sentAt } = await run.events.payment.receive();
  ```

- **A hasher that is a function.** Return an object instead. The `Hasher` type now describes the object.

  ```typescript
  // Before
  hasher: () => Object.assign(async (input) => ({ value: hmac(input) }), { for: async () => hmacAsync })

  // After
  hasher: () => ({ hash: (input) => ({ value: hmac(input) }), for: () => hmac })
  ```

- **`nextValue` on a `Hash`.** Use `nextValues`, a list.
- **`daemons.imminentRecurringRuns.maxOccurrencesPerSchedule`.** Use `maxOccurrencesCaughtUpPerSchedulePerPass`. A custom config provider needs the new name now.
- **`handler.cache` on `server()`.** The server never used it.
- **`NamedCreateCodec` in `@aikirun/codec`.** Use `CreateNamedCodec`.

### New Features

- **`encryption()` in the new `@aikirun/encryption` package encrypts payloads.** It uses AES-256-GCM with your own keys, and supports key rotation. It returns a codec, and a hasher that keeps stored input hashes from revealing the input. If your app already has runs or schedules, add the hasher in steps with `switchHashers()`.

  ```typescript
  const { codec, hasher } = encryption({
    name: "app-encryption",
    key: (keyId) => keyStore.get(keyId) ?? null,
    config: { keyId: "2026-12" },
  });

  client({ url, codec, hasher });
  ```

- **A codec that encrypts needs a hasher.** That's the codec from `encryption()`, or one you build with `codec({ ..., encrypts: true })` from `@aikirun/codec`. Without a hasher, TypeScript reports an error for a client's codec, and Aiki refuses to create that client, or to start a workflow or task whose input codec encrypts.

- **`@aikirun/hasher` changes the input hasher on a running app.** A new hasher gives the same input a different hash, so Aiki takes it for a different input. `switchHashers()` makes both hashes match while you move. `"default"` is the hash Aiki uses when you set no hasher.

  ```typescript
  const paymentsHasher = hasher({ name: "payments", hash: hmac });

  // 1. Deploy everywhere: new hashes still come from the default hasher
  switchHashers({ current: "default", next: paymentsHasher });

  // 2. Then switch: inputs hashed before still match
  switchHashers({ current: paymentsHasher, deprecated: ["default"] });
  ```

- **`switchCodecs()` takes the codec you'll switch to as `next`.** Deploy it everywhere first, so every process can read the new codec before any of them writes with it.

- **A workflow version or a task can have its own codec.** Set one for `input`, `output` or both, for example to keep one workflow's large input in object storage. It encodes before the client's codec, and decodes after it.

  ```typescript
  export const importCatalogV1 = importCatalog.v("1.0.0", {
    codec: { input: blobStorage },
    async handler(run, input: { products: string[] }) { /* ... */ },
  });
  ```

- **`npx @aikirun/create@latest` creates the quick start project.** It uses SQLite by default, or Postgres with `--db pg`. Run it with `bunx` to set the project up for Bun.

- **`aiki dashboard start` serves the dashboard from the `aiki` binary.** Open `http://localhost:9851`. Set `AIKI_SERVER_BASE_URL` if the server is not at `http://localhost:9850`.

### Improvements

- **A crashed worker's run is released after 45 seconds instead of 90.** Workers refresh their claim every 15 seconds instead of 30. If you raised `claimRefreshIntervalMs`, raise `claimIdleTimeoutMs` to match.
- **A run whose workers keep crashing is stalled after 24 hours.** It used to be handed to another worker without end. The limit is `daemons.stallUndeliverableRuns.maxAgeMs`, counted from when the run was queued. You can requeue a stalled run from the dashboard.
- **`getHandleById()` finds only runs of its own workflow version.** The id of any other run is now not found. It used to return a handle typed with the wrong output and events.
- **The server warns about runtime config keys it does not use.** A misspelled setting used to be ignored silently.
- **A daemon interval or shutdown timeout over 24.8 days is refused.** Timers can't wait that long, so it fired after 1 ms.
- **An unknown run, task or schedule option is refused with a 400.** It used to be stored and ignored.
- **A rejected API key says `Invalid API key`.** The client used to show `Cannot parse response body`.

### Bug Fixes

- **A cron run in the hour the clocks skip is no longer missed.** In `America/New_York` on 2026-03-08, the 02:30 run of `30 2 * * *` never happened. It now runs at 03:30.
- **A run no longer sleeps forever when a sleep's duration grows.** Raising a duration in the code of a running workflow made its runs sleep again on every wake. A new duration now applies only to sleeps a run has not started.
- **A failing client codec no longer fails the run.** Its error could reach a `catch` in the workflow or fail the run for good. The run now stops and is picked up again later, so it continues once the codec works.
- **A nested `switchCodecs()` decodes the oldest values.** Reusing a switch inside a new one failed with `UnknownCodecNameError` on values written by the inner switch's deprecated codecs.
- **Workflow output that JSON can't store fails the run.** The run was executed again and again instead.
- **A run is no longer handed to a second worker just after its claim was refreshed.** The release did not check the claim again, so the work could run twice.
- **Cancelling or pausing a run while it is being updated works on Postgres.** It could fail with `Workflow run not found` or a deadlock.
- **Sending an event again with the same reference id no longer wakes the run.** The wake also restarted the timeout of the wait.
- **A child workflow handle shows the current run after `refresh()`.** Its `run` stayed as it was when the child was created.

## 0.45.1

The server refuses any config setting that cannot work, not only a NaN. A context function that throws now fails its run like an error from the workflow handler.

### Improvements

- **The server refuses any config setting that cannot work.** 0.45.0 refused only a NaN. A negative, infinite or fractional value is now refused too, and so is zero, except in the few settings where zero has a meaning. The error names the setting and what was found: `Invalid config: daemons.recoverOverdueOutboxEntries.claimIdleTimeoutMs must be positive (was -5000)`.

### Bug Fixes

- **A context function that throws fails its run like an error from the workflow handler.** An error from the client's `context` function was only logged, and the run was delivered again and again without end. That error is now handled like an error from the workflow handler: the run waits for a retry if it has one left, or fails with cause `self`. The context function now sees the run as `running`.

## 0.45.0

A workflow can keep its payloads out of the client's codec with the new `clientCodecPolicy` run option. A workflow that catches the error the SDK stopped it with now stays stopped, and a task handler that uses `run` fails its task and its run. An invalid sleep duration fails the run at once, and a retry delay that ends after the year 9999 fails the run or task instead of leaving it running. The server refuses a NaN in its config, and pretty logs carry no color codes.

### New Features

- **`clientCodecPolicy` keeps a workflow's payloads out of the client's codec.** It is a run option, `"apply"` or `"skip"`, and `"apply"` is the default. With `"skip"`, the run's input, output and task payloads are stored as they are. The client's hasher still runs.

  ```typescript
  export const ingestMetricsV1 = ingestMetrics
    .v("1.0.0", { async handler(run, input) { /* ... */ } })
    .with("clientCodecPolicy", "skip");
  ```

  A child run follows its own policy, not its parent's. One start is refused: a child with `"skip"` under a parent whose payloads are encoded, because the parent's data would be stored unencoded in the child's input. The parent fails at once with cause `self` and is not retried. The stored error is `ChildWorkflowRunClientCodecSkippedError`, and its message names the child workflow and version. To start that child under an encoded parent, set the policy at the call:

  ```typescript
  await ingestMetricsV1.with("clientCodecPolicy", "apply").startAsChild(run, input);
  ```

  Like every run option, the policy is part of a schedule's definition: changing it on a scheduled workflow creates a second schedule on the next activation, and the old one keeps creating runs under the old policy until it is deactivated.

### Web UI

- **A schedule shows its codec policy.** When a schedule's workflow sets `clientCodecPolicy`, the schedule's details list it as Codec Policy, beside Retry and Pool.

### Improvements

- **The server refuses a NaN in its config.** Nothing checked the numbers in the runtime and handler config. At startup, the runtime now does not start and the handler is not created, and the error names the setting: `Invalid config: daemons.recoverOverdueOutboxEntries.claimIdleTimeoutMs is NaN`. When a config turns invalid later, the server keeps using the last valid one and logs an error naming the setting.
- **A retry strategy whose first retry would be after the year 9999 is refused with a 400.** Starting a run or a task with one answers `The retry delay is too long: the first retry would be after the year 9999`. A run's first retry counts from its start time, so a start delay is included. Later retries are checked when they are asked for.
- **An empty duration is refused with a message that names the fields.** `delay: {}` answered `options.delay must be valid according to an anonymous predicate (was {})`. It now answers `options.delay must be a duration with at least one of days, hours, minutes, seconds or milliseconds (was {})`.
- **Pretty logs carry no color codes when they go to a file.** They printed the terminal's color sequences wherever the output went. `consoleLogger({ pretty: true })` now prints plain text in the same layout, on a terminal too. The server with `PRETTY_LOGS=true` prints color on a terminal, and plain text elsewhere or when `NO_COLOR` is set.

### Bug Fixes

- **A workflow that catches the error that stopped it stays stopped.** The SDK stops workflow code by throwing, for example `WorkflowRunSuspendedError` when a task is waiting for its retry. A bare `catch` received that error too, and the workflow kept going.

  ```typescript
  try {
    await chargeCard.start(run);
  } catch {
    await refundCard.start(run);
  }
  ```

  ```
  charge-card fails and has retries left

  before   charge-card   awaiting_retry
           refund-card   completed        a refund for a charge that is still to be retried
           run           completed        charge-card is never retried

  after    charge-card   awaiting_retry
           refund-card   not started
           run           awaiting_task_retry
  ```

  The first such error now ends the execution. From then on, starting a task or a child workflow, sleeping, and waiting for an event or a child all throw that same error and send nothing, and the run is neither completed nor failed when the handler returns or throws. `TaskFailedError` does not end the execution, so the `catch` above still starts `refund-card` for a failed charge.

  When the run changes on the server before a sleep, an event wait or a child wait is recorded, workflow code now sees `WorkflowRunRevisionConflictError` where it saw `WorkflowRunSuspendedError`. Both end the execution.

- **A task handler that uses `run` fails its task and its run.** A task handler is not given the `run`, but a task defined inside a workflow handler can reach that handler's `run`. Nothing stopped it: a handler that slept ran twice, and one that started another task failed the run with a non-determinism error on a later replay. Starting a task or a child workflow, sleeping, or waiting for an event or a child through `run` is now refused before anything is sent. The task fails with `WorkflowRunUsedInTaskHandlerError` and is not retried, whatever its retry setting, and the run fails with cause `task`. Move the call into the workflow handler:

  ```typescript
  // Before
  const chargeCard = task({
    name: "charge-card",
    handler: async () => {
      await callBank();
      return sendReceipt.start(run);
    },
  });
  await chargeCard.start(run);

  // After
  const chargeCard = task({ name: "charge-card", handler: () => callBank() });
  await chargeCard.start(run);
  await sendReceipt.start(run);
  ```

- **A retry delay that ends after the year 9999 fails the run or task.** The server answers such a retry with a 400, and workers did not handle it. A run stayed `running`, was run again when its claim timed out, and was refused again, without end and without using up an attempt. A task stayed `running` while its run failed or retried with the 400 as its error. The run now fails with the handler's error, and the task fails and the workflow gets `TaskFailedError`.

- **An invalid sleep duration fails the run at once.** A duration is invalid when its total is zero, over 10 years or a fraction of a millisecond, or when a field is negative, NaN or infinite. It reached the workflow as an ordinary error, so a run with a retry strategy retried, asked for the same sleep and failed the same way until its attempts ran out. `run.sleep()` now fails the run with cause `self` and no retry. The stored error is named `InvalidSleepDurationError`.

## 0.44.0

Timers are more exact: a timer left over from an earlier wait no longer ends a later one, and timers no longer run late after a due-timers consumer stops. Two calls that create the same run or the same schedule at the same moment now both get it. A schedule activated again after being deactivated starts from its next occurrence. The built-in console logger is exported with a level and a pretty option, prints JSON by default, and logs the steps of a run at `debug`. A member of an organization can no longer read its invitations. The dashboard asks before a destructive action, and an organization admin can use any of its namespaces. SQLite needs no driver now: Aiki uses the SQLite built into Node.js and Bun, and requires Node.js 22.16 or Bun 1.4. One Postgres migration (`0045`) ships with this release.

### Breaking Changes

- **One Postgres migration ships with this release.** `0045` widens `schedule.interval_ms` to a 64-bit integer. SQLite has no new migration. Apply it before starting this version:

  ```bash
  npx aiki-server migrate apply
  # or, with the aiki binary
  aiki migrate apply --package server
  ```

- **SQLite needs no driver: Aiki uses the SQLite built into Node.js and Bun.** `@libsql/client` is no longer used. `@aikirun/server` and `@aikirun/iam` no longer declare it as a peer dependency, so you can remove it from your project. An existing database file works as it is.

  ```bash
  npm uninstall @libsql/client
  ```

  On Node.js 22 and 24, a process prints this the first time it opens the database. It is Node's notice about its built-in SQLite:

  ```
  ExperimentalWarning: SQLite is an experimental feature and might change at any time
  ```

- **Aiki requires Node.js 22.16 or Bun 1.4.** The minimum was Node.js 22 or Bun 1.0. On an earlier version the SQLite provider fails with `the sqlite provider requires node:sqlite, which ships with Node 22.16 and later and with Bun 1.4 and later`. The published packages declare `engines.node >=22.16`; with npm's `engine-strict` setting on, installs on older Node versions fail. The `aiki` binary and the Docker images are built with Bun 1.4.2, so they need nothing.

- **The default logger prints one JSON line per entry.** The logger that `client()`, `server()` and `migrateApply()` fall back to used to print coloured, multi-line entries. An error in an entry is written with its name, message, stack and the errors it wraps.

  ```
  {"level":"info","time":1791348078090,"orderId":"order-1","msg":"Payment authorized"}
  ```

  To keep the old output, pass the logger yourself:

  ```typescript
  import { client, consoleLogger } from "@aikirun/client";

  const aikiClient = client({ url, logger: consoleLogger({ pretty: true }) });
  ```

  The compose files now default `PRETTY_LOGS` to `false` as well. Set `PRETTY_LOGS=true` in `.env` to keep the coloured output there.

- **Activating a deactivated schedule again no longer runs what it missed.** Deactivating left the schedule's next run where it was, so activating it again ran the occurrences in between, as the overlap policy decides. It now starts the way a new schedule does: an interval schedule runs one interval after the activation, and a cron schedule runs the next time its expression matches. Pausing and resuming still runs what was missed.

  ```
  10:00:00  the schedule fires, every minute     next run 10:01:00
  10:00:30  it is deactivated
  10:05:30  it is activated again
            before  allow                  10:01:00 to 10:05:00 run, five runs; next run 10:06:00
                    skip, cancel_previous  10:05:00 runs; next run 10:06:00
            after   any overlap policy     nothing runs; next run 10:06:30
  ```

- **An activation whose hashes match two schedules is refused.** An activation that declares a current and a deprecated hash can match two schedules: one stored under the old hash, and one created under the new hash by an activation that did not declare the old one. It now fails with `SCHEDULE_CONFLICT`, and neither schedule is touched. It used to fail with a database error, a 500. An activation by reference id is refused in this case too; it used to return the schedule holding the reference id when that one was stored under the current hash.

- **The Redis timer queue's signal key has a new name.** Update any Redis ACL rules or tooling that match key names. The timers key is unchanged unless it contains a brace outside a hash tag. `aiki:timers:signal` is no longer used and can be deleted.

  ```
  key passed       signal key before       signal key after
  aiki:timers      aiki:timers:signal      {aiki:timers}:signal
  aiki:{timers}    aiki:{timers}:signal    aiki:{timers}:signal
  ```

- **`TimerPriorityQueue.add` takes `{ timers, overdueRank }`.** This affects a custom timer queue only. The queue has to wake a waiter with the front's rank when the front was already at or below `overdueRank` before the add.

  ```typescript
  // Before
  add(timers);

  // After
  add({ timers, overdueRank });
  ```

- **The auth route that lists an organization's invitations is no longer served.** `GET /auth/organization/list-invitations` returns 404. It returned every invitation to any member of the organization, and the dashboard did not use it. An owner or admin still gets the invitations with the rest of the organization, from `/auth/organization/get-full-organization`.

### New Features

- **`consoleLogger()` is exported from `@aikirun/client` and `@aikirun/server`.** `level` is the lowest level printed: `"trace"`, `"debug"`, `"info"`, `"warn"` or `"error"`, `"info"` by default. `pretty` prints the coloured, multi-line entries, and is `false` by default.

  ```typescript
  const logger = consoleLogger({ level: "warn", pretty: true });
  ```

- **`database()` takes a logger.** `database({ provider: "pg", url }, { logger })` sends Postgres warnings to it at `warn` and other notices at `debug`. The driver used to print each notice to the console as a raw object.

- **`migrateApply()` takes a logger.** `migrateApply({ db, logger })` in `@aikirun/server` and `@aikirun/iam` logs each migration it applies, and Postgres notices, through it. Without one it uses the console logger.

### Web UI

- **The dashboard asks before a destructive action.** Removing a namespace or one of its members, cancelling an invitation, revoking an API key, deactivating a schedule and cancelling a run each ran on the first click. The button now turns into a question in place, and the action runs on Confirm. Removing a namespace also revokes its API keys, and the question says so.

### Improvements

- **The steps of a run are logged at `debug`.** A run starting and completing, a task starting and completing, a sleep, a wait for an event or a child, an event being sent, a run being created, and the server's line for each of these requests were at `info`. Still at `info`: a client or worker starting, a worker stopping, a schedule activated, a run paused, resumed, cancelled or woken up, a run awaiting retry, and stalled runs.
- **A request that fails validation says which field is wrong.** The 400 used to say `Input validation failed` and nothing else. It now lists each problem, for example `Input validation failed: options.retry.factor must be at least 1 (was 0.5)`.
- **An invalid cron expression or timezone is refused with a 400.** Activating a schedule with one returned a 500. The message names the field: `Invalid cron expression "61 9 * * *": ...` or `Invalid cron timezone "Europe/Atlantis"`.
- **A time after the year 9999 is refused with a 400.** This covers a run's start delay, a sleep, the timeout of an event wait or a child wait, a retry delay, a task's retry delay, and a schedule's interval. Postgres failed these with a database error, and SQLite stored a time no date can express.
- **`migrate apply` no longer prints Postgres's skip notices.** On every run after the first, Postgres answered `CREATE SCHEMA IF NOT EXISTS` with a notice that the driver printed as a raw object. The command's own lines now go through the console logger: `Applying migration 0001_blue_firelord`.
- **The tests also run on macOS and Windows.** CI runs the unit tests and the SQLite integration tests on macOS 15 and on Windows, under Bun and under Node 22. A release waits for them.

### Bug Fixes

- **A timer left over from an earlier wait no longer ends a later one.** When a wait ended early, its timer stayed in the timer queue. If the run was waiting again in the same status when the timer came due, the timer was applied to the new wait: an event wait with no timeout was timed out, or a sleep ended early. A timer now takes effect only when the run's own due time has passed.
- **Timers fire on time again after a due-timers consumer stops.** When the consumer that was about to wake for the earliest timer stopped, the others kept waiting, and every later timer fired from the polling daemons instead, up to 10 seconds late, until a server restarted. Adding a timer now wakes a consumer when the timer at the front of the queue is overdue. The request handler's config gains `imminentRuns.overshootMs`, 30 ms by default, to match the consumer's.
- **A task whose output is rejected is marked `failed`.** When the output failed the task's output schema, the run failed with cause `self` and the task stayed `running`. When the output could not be stored as JSON, the handler ran again on each retry. In both cases the task now goes `failed` at once and the run fails with cause `task`, without a task retry or a workflow retry.
- **Two calls that create a run under the same reference id at once both get the run.** On Postgres the second call failed with a database error, a 500. It now gets what any later call gets: the run when its input matches, and the conflict policy when it differs.
- **Two activations that create the same schedule at once both get the schedule.** On Postgres the second one failed with `SCHEDULE_CONFLICT`, though the schedule that existed was the one it asked for.
- **`return_existing` returns the schedule with its own workflow.** When a reference id already belonged to a schedule of another workflow, the response named the workflow from the request, and a workflow was created for the request's name and version. The response now names the schedule's own workflow, and nothing is written.
- **Interval schedules longer than 24.8 days work on Postgres.** The interval was stored in a 32-bit column, so activating one failed with a database error. SQLite was not affected.
- **An unknown CLI command exits with an error.** `aiki` and each package's own CLI printed the help and exited with code 0, so a typo in a script passed as a success. They now print `Unknown command "..."` and exit with 1.
- **A member of an organization can no longer read its invitations.** An invitation is accepted with its id, by a signed-in user whose address matches the invited one, and Aiki does not verify addresses. The auth API returned every invitation, id included, to any member of the organization. A member could sign up with an invited address that had no account yet and accept that invitation, including one for an admin. Invitations are now returned only to the organization's owner and admins.
- **An organization owner or admin can use a namespace they are not a member of.** The dashboard listed every namespace to them and showed the one they picked as selected, but its runs did not load unless they had been added to it. Selecting a namespace now works for anyone with a role in it: an owner or admin of the organization, or a member of the namespace.

### Documentation

- New **Defining a Task Inside a Workflow** section in the tasks doc, with a warning about a handler that takes no input. The quick start's workflow sends a receipt from a task when the payment arrives, so the run's completion shows in the terminal. The logging guide covers the built-in console logger, what Aiki logs at each level, and that a line logged in a workflow handler prints again on a replay. The schedules doc compares pausing with deactivating, and the schedules and reference ids docs name the `code` of each conflict error.

## 0.43.2

A run now survives a worker crash during a task and a lost request to the server. Both used to fail the run.

### Bug Fixes

- **A worker crash during a task no longer fails the run.** When a worker died while a task was running, the next worker to pick up the run treated the unfinished attempt as a failed one. With the default `never` retry it failed the run with `Task retry not allowed` and left the task `running`. With a retry strategy, each crash used up one attempt. The attempt now runs again as the same attempt, under every strategy. A task with `never` can therefore run again after a crash.
- **A request that gets no answer no longer fails the run.** When a state transition, task update or child workflow start got no response, the error surfaced in the workflow code and the run was recorded as `failed`, or used up a workflow attempt. The executor now stops, and the run is recovered the same way as after a crash: it resumes once its claim goes idle, 90 seconds by default. The same applies when the server answers with a 5xx, or the request times out (408) or is rate-limited (429). Workflow code sees this as a `WorkflowRunStateUnknownError`, exported from `@aikirun/workflow`.

## 0.43.1

IAM works on a fresh install again, cron schedules work on Node, and a jittered retry no longer fails a run or retries it forever. A schedule's first run is on time, and the server stops on `SIGTERM` when Postgres is unreachable. Projects that type-check their dependencies compile against `@aikirun/workflow` again, and the dashboard Docker image can be told which address to listen on.

### Breaking Changes

- **IAM has one new migration and uses better-auth 1.7.** `@aikirun/iam` declared `better-auth: ^1.4.14`, so a fresh install got better-auth 1.7. That version expects two columns the IAM schema did not have, and sign-up returned 500. IAM now declares `~1.7.7`, and the migration adds `namespace.member_count` and `namespace_member.membership_key`. Existing rows need no backfill. Apply it before starting this version:

  ```bash
  npx aiki-iam migrate apply
  # or, with the aiki binary
  aiki migrate apply --package server,iam
  ```

### Improvements

- **A schedule's first run after it becomes active is on time.** On a server with a timer queue, activating or resuming a schedule adds a timer for its next run when that run is within 30 seconds. The run used to wait for the next scan, up to 10 seconds late.
- **`close()` on the database takes a time limit.** `database(...).close({ timeoutMs })` waits that long for running queries, 5 seconds by default, then closes the Postgres connections anyway.
- **Exponential and jittered retries accept a fractional `factor`.** Any value of 1 or more works, such as `1.5`. The server rejected everything but whole numbers, although the SDK's type allowed them.
- **The dashboard Docker image reads its listen address from `AIKI_DASHBOARD_HOST`.** It defaults to `0.0.0.0`, as before. Run the container with `--network host` and `AIKI_DASHBOARD_HOST=127.0.0.1` to open the dashboard to this machine only. With a published port (`-p`), keep the default.
- **The tests also run on Node.** CI runs the unit and integration tests on Node 22 as well as on Bun.

### Bug Fixes

- **Cron schedules work on Node.** Activating one returned 500 with `CronExpressionParser.parse is not a function`. Bun was not affected, and neither were interval schedules.
- **A jittered retry no longer fails the run or retries it forever.** The strategy produced a delay with a fraction of a millisecond, which the server rejects. A task with a jittered retry failed its run with `Input validation failed`. A workflow with one was executed again every time its claim expired, past `maxAttempts`. Delays are now whole milliseconds, and a jittered delay is at least 1 ms.
- **An event sent to several runs is delivered once to each.** A run listed twice in the request received the event twice, unless the send carried a reference ID.
- **The server stops on `SIGTERM` when Postgres is unreachable.** The app server and the `aiki` binary kept running, because closing the database never finished. They now exit about 10 seconds after the signal.
- **`@aikirun/types` exports `./infra/hasher`.** It exported `./infra/hash`, a file the build never produced, while the types of `@aikirun/workflow` import `@aikirun/types/infra/hasher`. A project with `skipLibCheck: false` failed to compile with `Cannot find module '@aikirun/types/infra/hasher'`. This was broken since 0.39.0.

## 0.43.0

Aiki now runs on SQLite as well as Postgres, and SQLite is the default in the docs: the database is one file, with no server to run. A new package, `@aikirun/codec`, builds codecs that record their name, run in sequence, and switch from an old codec to a new one. The server and IAM log which migrations a database is missing when they first connect, and errors print what caused them. A run's history is ordered by revision instead of by id, so servers whose clocks disagree no longer list it out of order, and `handle.wait()` no longer misses a finished run for the same reason. Redis and in-memory queues are isolated by namespace. The server listens on `127.0.0.1` by default. Four database migrations (`0041` through `0044`) ship with this release, and the server, workers and clients must be upgraded together.

### Breaking Changes

- **`DATABASE_PROVIDER` is required.** It used to default to `pg`. This applies to the `aiki` binary, the Docker images, the app server and the `migrate` commands. With `sqlite`, `DATABASE_PATH` is required too.

  ```bash
  # Before: pg was implied
  DATABASE_URL=postgresql://user:password@host:5432/aiki

  # After
  DATABASE_PROVIDER=pg
  DATABASE_URL=postgresql://user:password@host:5432/aiki
  ```

- **The compose files have no default for `DATABASE_PROVIDER` or `DATABASE_URL`.** `docker compose up` fails until `.env` sets `DATABASE_PROVIDER`. With SQLite, the data lives in the `aiki-data` volume at `/data/aiki.db`.

- **The server listens on `127.0.0.1` by default.** It used to listen on `0.0.0.0`. A server started from the binary or from source without `AIKI_SERVER_HOST` no longer accepts connections from other machines. To serve them, set `AIKI_SERVER_HOST=0.0.0.0` and turn on authentication with `AIKI_SERVER_AUTH_SECRET`. The Docker images and compose files still listen on `0.0.0.0`.

- **Redis queue keys have a new format.** Update any Redis ACL rules or tooling that match key names; a per-namespace ACL can match `~aiki:{<namespace-id>}:*`. The old `aiki:workflow:*` keys are no longer read and can be deleted.

  ```
  before  aiki:workflow:user:billing:1.0.0
  after   aiki:{<namespace-id>}:workflow:user:billing:1.0.0
  ```

- **A codec declares its output type, and that output must survive JSON.** `Codec` and `CreateCodec` in `@aikirun/types` now take the type `encode` returns. `client()` rejects a codec at compile time if `encode` returns binary data, a `Date`, `any` or `unknown`. Codecs built with `codec()` from `@aikirun/codec` get the type inferred.

  ```typescript
  // Before
  const encryptCodec: CreateCodec = () => ({
    encode: async (payload) => encrypt(JSON.stringify(payload)),
    decode: async (encoded) => JSON.parse(decrypt(encoded as string)),
  });

  // After
  const encryptCodec: CreateCodec<string> = () => ({
    encode: async (payload) => encrypt(JSON.stringify(payload)),
    decode: async (encoded) => JSON.parse(decrypt(encoded as string)),
  });
  ```

- **The published packages require Node.js 22+.** Each declares `engines.node >=22`; with npm's `engine-strict` setting on, installs on older Node versions fail.

- **Four migrations ship with this release, and 0.42 and 0.43 don't work against each other.** `0041` adds `schedule.revision`. `0042` adds `state_transition.revision` and `0043` adds `state_transition.task_sequence`; both fill in every existing row, so they take longer on a large database. `0044` adds `workflow.name_lowercase`. The migrations table also changes format, and `migrate apply` from 0.42 fails on it afterwards. Upgrade the server, workers and clients together:

  1. Back up the database. Once it's migrated, the only way back to 0.42 is restoring the backup.
  2. Stop the servers and workers.
  3. Run `migrate apply` from 0.43.
  4. Start the servers, then the workers, all on 0.43.

### New Features

- **SQLite database provider.** Aiki can now store everything in one file, with no database server to run. It works for the server and IAM, embedded in your app, in the `aiki` binary, in both Docker images, and in `aiki-server` / `aiki-iam migrate`. Install the driver, `@libsql/client`, next to `@aikirun/server`; like `postgres`, it is an optional peer dependency. From the environment, set `DATABASE_PROVIDER=sqlite` and `DATABASE_PATH=./aiki.db`.

  ```typescript
  import { database, server } from "@aikirun/server";

  const aikiServer = server({ db: database({ provider: "sqlite", path: "./aiki.db" }) });
  ```

- **`@aikirun/codec` builds codecs.** `codec({ name, encode, decode })` stores each encoded value with the name of the codec that wrote it. `pipeCodecs(compress, encrypt, offload)` encodes through the codecs in order and decodes in reverse. `switchCodecs({ current, deprecated })` encodes with `current` and decodes each stored value with whichever codec wrote it, so you can move to a new codec and still read old values. Each returns a codec that `client()` takes as is, so they work alone or nested inside each other.

  ```typescript
  import { codec, pipeCodecs, switchCodecs } from "@aikirun/codec";

  const url = "http://localhost:9850";
  const gzip = codec({ name: "gzip", encode: gzipToBase64, decode: gunzipFromBase64 });
  const aesV1 = codec({ name: "aes-v1", encode: encryptV1, decode: decryptV1 });
  const aesV2 = codec({ name: "aes-v2", encode: encryptV2, decode: decryptV2 });

  // Compress, then encrypt
  client({ url, codec: pipeCodecs(gzip, aesV2) });

  // Encrypt with aes-v2; values that aes-v1 wrote still decode
  client({ url, codec: switchCodecs({ current: aesV2, deprecated: [aesV1] }) });

  // Compress, then encrypt with aes-v2; values that pipeCodecs(gzip, aesV1) wrote still decode
  client({ url, codec: pipeCodecs(gzip, switchCodecs({ current: aesV2, deprecated: [aesV1] })) });
  ```

- **Missing migrations show up in the logs.** The first time the server and IAM connect to the database, they check which of their migrations it has applied. If none are, they log an error; if some are missing, a warning naming them. Both link to the docs on applying migrations. The check runs in the background and doesn't delay startup.

- **A client can ask which namespace its API key belongs to.** `client.api.identity.getV1({})` returns the organization and namespace.

### Web UI

- **The run timeline shows dates.** A day separator marks where the timeline crosses midnight, an attempt's time range shows dates when it spans days, and hovering over any time shows the full date and time. Event wait times show the date when it isn't today.
- **The API Keys snippet shows the server's address.** It uses the address the dashboard reaches the server at, instead of `http://localhost:9850`.

### Improvements

- **The workflow name search ignores case.** `send` finds `Send-Invoices`, and the search reads an index instead of checking every row. Accented letters still only match themselves: `ecr` doesn't find `Écrire-facture`.

- **Errors print what caused them.** The console logger, the `migrate` commands and the `aiki` binary print one line for each error an error wraps, so a failed query shows the database's reason:

  ```
  err: Error: Failed query: select "id", ... from "workflow_run" where ...
    Caused by: PostgresError [42P01]: relation "workflow_run" does not exist
  ```

- **`migrate apply` refuses a changed migration.** It stops before applying anything when the SQL of a migration it already applied has changed since.

- **A custom subscriber receives the worker's `api` client.** It's on the subscriber's context, next to `workerId` and `workflows`.

### Bug Fixes

- **`handle.wait()` no longer misses a finished run.** When two servers' clocks disagreed, it could keep polling after the run had finished, until its timeout or forever without one. The server now answers from the run's current status.
- **A run's history lists in the order it happened.** Transitions were ordered by id, and an id carries the clock of the server that wrote it. When servers' clocks disagreed, or two transitions fell in the same millisecond, the dashboard timeline and the state transitions API could list them out of order. A run's history is now ordered by the run's revision, and the task changes within a revision by the order the worker sent them. A schedule's history is ordered by the schedule's revision. Existing history keeps its current order.
- **Namespaces sharing a Redis no longer share queues.** Their runs went into the same queue, so a worker could pick up another namespace's run, fail to load it, and drop it. Redis and in-memory queue names now include the namespace.
- **A `:` in a workflow name, version or pool no longer merges two queues.** `billing:v2` at `1.0.0` and `billing` at `v2:1.0.0` both became `billing:v2:1.0.0`. Queue name parts are now escaped.
- **`migrate apply` applies each migration once.** It recorded migrations by the hash of their SQL, so it skipped a migration whose SQL matched an earlier one, and two migrators running at once could both apply the same migration. It now records them by tag.

### Documentation

- The quick start is rewritten around SQLite: you start the app, crash it mid-wait, and watch the run continue. The installation and IAM guides show SQLite and Postgres side by side. The events doc explains the mailbox and how to send an event from code that didn't start the run, with `send(client, runId, …)` or `sendByReferenceId(…)`. The tasks doc covers task states and when tasks are retried or discarded, the subscribers doc covers the in-memory subscriber, and the docs now require Node.js 22+.

## 0.42.0

`@aikirun/memory` is now published: a server and worker sharing one process get timer dispatch and work delivery without an external service. An event wait reports when it resolved. Two Redis connection hangs are fixed, and a missing `postgres` driver now names itself instead of failing inside a drizzle internal.

### Breaking Changes

- **An event wait result carries a timestamp.** `receivedAt` on the received branch, `timedOutAt` on the timeout branch. Reading the result is unaffected; a test double that constructs one needs the new field.

  ```typescript
  const result = await run.events.orderShipped.wait({ timeout: { minutes: 30 } });
  const at = result.timeout ? result.timedOutAt : result.receivedAt;
  ```

### New Features

- **`@aikirun/memory` is published.** `inMemoryQueue()` pairs a publisher and a subscriber over one in-process broker, and `inMemoryTimerPriorityQueue()` gives an embedded server the timer queue it otherwise lacks — without one, a short sleep or retry waits for the next database scan.

  ```typescript
  import { inMemoryQueue, inMemoryTimerPriorityQueue } from "@aikirun/memory";

  const queue = inMemoryQueue();

  const aikiServer = server({
    db: database({ provider: "pg", url: databaseUrl }),
    runtime: { publisher: queue.publisher },
    timerPriorityQueue: inMemoryTimerPriorityQueue(),
  });

  const aikiWorker = worker({ workflows: [orderWorkflowV1], subscriber: queue.subscriber });
  ```

- **`inMemoryTimerPriorityQueue()` can be cleared.** Its `clear()` drops every queued timer and any wake they left pending. The factory's state outlives a server stop and start, so this is how that state is emptied.

### Improvements

- **A server started without a timer priority queue says so.** It logs a warning: runs may wake seconds later than expected, because due work is found by scanning the database on an interval.
- **`DATABASE_MAX_CONNECTIONS` is optional.** Left unset, the pool size is the postgres driver's own default rather than Aiki's `10`. The `ssl` option is likewise absent when there is no CA cert, where an explicit `undefined` had been overriding the driver's default.

### Bug Fixes

- **A missing `postgres` driver names itself.** The guard that names the package to install sat below `import("drizzle-orm/postgres-js")`, which imports the driver itself and threw first with a Node resolution error pointing at a drizzle internal.
- **The Redis timer waiter no longer deadlocks.** Its duplicated client waited for a first command before connecting, while the connection waited to be ready before sending one.
- **The Redis ready handshake gives up.** A client that never starts connecting emits no events at all, so the handshake waited forever. It now rejects after the connection's own `connectTimeout`, naming the status it was stuck on.

### Documentation

- The install lists gain `postgres`, the driver for the `pg` provider that `@aikirun/server` declares as an optional peer dependency, and the installation page and quick start state that Aiki ships ESM only. A new troubleshooting section covers the macOS quarantine on a downloaded binary and reaching a database on the host from the container.

## 0.41.1

A run that goes to sleep, parks on a retry, or parks on an event or a child with a timeout now arms its wake-up timer as the transition commits, so a short wait fires on time instead of waiting for the next poll.

### Improvements

- **A parked run arms its own wake-up timer.** Transitioning a run into `sleeping`, `awaiting_retry`, `awaiting_task_retry`, or a timed wait on an event or a child queues that timer on commit when the wake-up falls inside the lookahead window. Only a run entering `scheduled` did this before, so a five-second sleep waited for the next poll of the daemon that scans for it — 10 seconds apart by default. A wait with no timeout has no timer; the event, or the child finishing, wakes the run.

## 0.41.0

This release reworks how a schedule catches up after a gap. A schedule counts what it owes from its stored next run and fires at most three occurrences per pass, arming its own timer for whatever is left, so a long backlog is worked through in batches rather than all at once. Schedule status changes are now validated transitions recorded as history: pausing a deactivated schedule is refused instead of silently applied, and activating a paused schedule leaves it paused. `trigger` is gone from the start options, replaced by a plain `delay`, and a duration is always an object — the raw-milliseconds form is no longer accepted. Three database migrations (`0038` through `0040`) ship with this release.

### Breaking Changes

- **`trigger` is replaced by `delay`.** A delayed start takes a duration directly, counted from the moment the run is created. The `TriggerStrategy` type and the `@aikirun/types/workflow/run/trigger` module are gone, and `{ type: "immediate" }` has no replacement — omit `delay` and the run is due immediately.

  ```typescript
  // Before
  await notify.with("trigger", { type: "delayed", delay: { seconds: 5 } }).start(client, input);
  await notify.with("trigger", { type: "delayed", delayMs: 5_000 }).start(client, input);

  // After
  await notify.with("delay", { seconds: 5 }).start(client, input);
  ```

- **A duration is always an object.** The `Duration` type — `number | DurationObject` — is removed from `@aikirun/lib/duration` and `@aikirun/workflow`. `run.sleep` and `toMilliseconds` take a `DurationObject` carrying at least one of `days`, `hours`, `minutes`, `seconds`, `milliseconds`.

  ```typescript
  // Before
  await run.sleep("short-delay", 5_000);

  // After
  await run.sleep("short-delay", { milliseconds: 5_000 });
  ```

- **`StateTransition` no longer exists as a union.** `@aikirun/types/workflow/state-transition` exports `WorkflowRunStateTransition` and `TaskStateTransition` on their own; `StateTransitionBase`, `STATE_TRANSITION_TYPES`, and `StateTransitionType` are gone. `WorkflowRunListTransitionsResponseV1.transitions` is typed as the union of the two.

  ```typescript
  // Before
  import type { StateTransition } from "@aikirun/types/workflow/state-transition";
  function render(transitions: StateTransition[]) {}

  // After
  import type { TaskStateTransition, WorkflowRunStateTransition } from "@aikirun/types/workflow/state-transition";
  function render(transitions: Array<WorkflowRunStateTransition | TaskStateTransition>) {}
  ```

- **Activating a paused schedule leaves it paused.** Only `resume()` ends a pause. Activation is otherwise idempotent as before, and a deactivated schedule still comes back on activation, recorded as `reactivated`.

- **Activation no longer resets a schedule's next run.** A schedule picks up from the next run it was holding, so a reactivated schedule under `"allow"` works through the occurrences it missed while it was inactive. Attaching a reference id to an existing schedule leaves its next run untouched too.

- **`pause()` and `resume()` are refused on a deactivated schedule.** Both fail with a 400 instead of silently succeeding; `activate()` is what brings a deactivated schedule back. Pausing an already-paused schedule, or deactivating an already-deactivated one, stays a no-op and writes no history.

- **Three migrations ship with this release.** `0038` makes `schedule.next_run_at` `NOT NULL`. `0039` adds `schedule` to the `state_transition_type` enum. `0040` adds `schedule.latest_state_transition_id` (`NOT NULL`, backfilled with a minted transition row per existing schedule) and `state_transition.schedule_id`, makes `state_transition.workflow_run_id` and `attempt` nullable, and turns `state_transition.status` into a column generated from `state`.

### New Features

- **Schedules catch up in batches.** A schedule counts what it owes from its stored next run and fires at most `maxOccurrencesPerSchedule` occurrences per pass — default 3, under `daemons.imminentRecurringRuns`. Whatever is left stays due, and where a timer queue is configured the schedule arms a timer that is due at once, so the rest go on the next pass. With `overlapPolicy: "allow"` every missed occurrence runs, oldest first, whether the gap came from downtime or from the schedule being deactivated; `"skip"` and `"cancel_previous"` run only the most recent one, as before.

- **A schedule arms its own next timer.** When the next occurrence falls inside the lookahead window, firing a schedule queues that timer on commit instead of leaving it to the next poll.

- **Schedule status history.** Every status change is recorded as a `state_transition` row the schedule points at, and an active schedule carries the reason it became active: `activated` on creation, `resumed` from paused, `reactivated` from inactive. `ScheduleState`, `ScheduleStateActive`, `ScheduleStatePaused`, `ScheduleStateInactive`, `ScheduleActiveReason`, and `SCHEDULE_ACTIVE_REASONS` are exported from `@aikirun/types/schedule`. The history is stored but not yet served over the API or shown in the dashboard.

### Improvements

- **Schedule writes lock the row they matched.** Activation, pause, resume, and deactivation take `FOR UPDATE` on the matching schedule inside a transaction, so concurrent activations, a payload upgrade racing a reactivation, and a reference adoption racing a status change all settle on one schedule.

- **`state_transition.status` is generated from `state`.** The database computes the column from the state it describes, so the two cannot disagree.

- **Every table with `updated_at` is checked for its trigger.** A new integration test in `@aikirun/server` and `@aikirun/iam` fails if a table declares the column without the trigger that maintains it.

### Bug Fixes

- **Adopting a reference id no longer duplicates a schedule.** When the reference id was free and the definition already existed unreferenced, an activation that lost the race to attach it fell through and created a second schedule for the same definition. The locked lookup settles the race, and both activations return the same schedule.

- **Adopting a reference id no longer activates a paused schedule.** Attaching a reference used to set the schedule active and reset its next run; it now records the activating client's payload and leaves the status alone.

### Documentation

- New **Delayed Start** section in the workflows doc. The schedules doc says what each overlap policy does with missed occurrences, and spells out that re-activating does not resume a paused schedule. The sleeps doc drops the milliseconds form. Endpoint publishing is marked coming soon across the README, the architecture docs, and the landing page, which also gains an "Infrastructure is optional" section.

## 0.40.0

This release lets a client bring its own codec, so payloads can be encrypted or compressed end to end without the server knowing, and adds a `priority` run option. A run whose task is waiting out a retry delay now has its own status instead of sitting in `running`. Inputs, outputs, and event data that are not plain JSON are rejected at compile time, with the offending path in the error. Under load, run creation no longer serializes on the workflow row, bulk transitions lock rows in id order, and every daemon works through its pages in bounded concurrent chunks. The dashboard is usable at phone width. Nine database migrations (`0029` through `0037`) ship with this release.

### Breaking Changes

- **Non-serializable inputs, outputs, and event data fail to compile.** `task()` and `workflow.v()` check every input, output, and event data type. A `Date`, `Map`, `Set`, `bigint`, function, class instance, or `any` anywhere inside them is a compile error naming the path. The `Serializable` type is no longer exported from `@aikirun/workflow`.

  ```typescript
  const fetchOrder = task({
  	name: "fetch-order",
  	async handler(orderId: string) {
  		return { orderId, placedAt: new Date() };
  	},
  });
  // error: ... '{ "Aiki: not serializable": "output.placedAt is Date" }'
  ```

- **Run, task, and event records no longer carry type parameters.** `WorkflowRunRecord<Input, Output>`, `WorkflowRunState<Output>`, `TerminalWorkflowRunState<Output>`, `WorkflowRunStateCompleted<Output>`, `TaskRecord<Input, Output>`, `TaskState<Output>`, `TaskStateCompleted<Output>`, and `EventWait<Data>` are all non-generic. A stored `input`, `output`, or event `data` is typed `OpaquePayload` — the form the server holds, which a codec may have transformed — so it cannot be read as the domain type off a record. Decoded, typed values arrive where the SDK hands them to you: the handler's `input`, a task's return value, an event waiter's `data`, and the `state.output` of a `wait()` result.

- **`WorkflowRunHandle` and `WorkflowRun` dropped their `Input` type parameter.** `WorkflowRunHandle<Input, Output, Context, TEvents>` is now `WorkflowRunHandle<Output, Context, TEvents>`, `ChildWorkflowRunHandle` likewise, and the `run` a handler receives is `WorkflowRun<Context, TEvents>`.

  ```typescript
  // Before
  function report(run: WorkflowRun<OrderInput, MyContext>) { ... }
  let handle: WorkflowRunHandle<OrderInput, OrderOutput, MyContext>;

  // After
  function report(run: WorkflowRun<MyContext>) { ... }
  let handle: WorkflowRunHandle<OrderOutput, MyContext>;
  ```

- **`attempts` moved off task states onto the task.** `TaskInfo` and `TaskRecord` carry `attempts` and `options` at the top level; `TaskStateRunning`, `TaskStateCompleted`, `TaskStateFailed`, `TaskStateAwaitingRetry`, and `TaskStateDiscarded` no longer have `attempts`. On the wire, `task.transitionStateV1` names its state `state` instead of `taskState`, takes `attempts` beside it, and the `retry` variant carries only `id` and `attempts`.

  ```typescript
  // Before
  taskInfo.state.attempts

  // After
  taskInfo.attempts
  ```

- **Workflow stats are gone from the API.** `workflow.getStatsV1` is removed with no replacement. `workflow.listV1` and `listVersionsV1` no longer take `sort`, and their items no longer carry `runCount`, `lastRunAt`, or `firstSeenAt`. The `Workflow`, `WorkflowVersionStats`, `WorkflowStats`, `WorkflowGetStatsRequestV1`, and `WorkflowGetStatsResponseV1` types are removed.

- **The API contract declares what the client applied.** `workflowRun.createV1` and `schedule.activateV1` require `clientHasherApplied` and `clientCodecApplied`; `sendEventV1`, `multicastEventV1`, and `multicastEventByReferenceV1` require `clientCodecApplied`. Run, schedule, and event-wait records carry the same flags. Upgrade the server and SDKs together.

- **Server runtime config: `limit` is now `pageSize`, and `daemons.imminentRetryableTasks` is now `daemons.imminentTaskRetryableRuns`.** This applies to every daemon block in `ServerRuntimeConfigOverrides` and to `dueTimersConsumer`; an override under an old key is ignored. The daemon's log and span name changes from `process-imminent-retryable-tasks` to `process-imminent-task-retryable-runs`.

  ```typescript
  // Before
  staticRuntimeConfigProvider({ daemons: { imminentRetryableTasks: { limit: 500 } } });

  // After
  staticRuntimeConfigProvider({ daemons: { imminentTaskRetryableRuns: { pageSize: 500 } } });
  ```

- **A sleep must be a whole number of milliseconds, at most ten years.** The server now enforces on `transitionStateV1` what the SDK already enforced, so a fractional or longer `durationMs` is rejected.

- **A fenced-out worker sees a revision conflict.** A state transition with a stale `expectedRevision` fails with `WorkflowRunRevisionConflictError` before the transition's legality is checked, where it could previously surface as `InvalidWorkflowRunStateTransitionError`.

### New Features

- **Bring your own codec.** `client({ codec })` takes a `CreateCodec`. The SDK runs `encode` over workflow input, task input and output, workflow output, event data, and schedule input before they leave the process, and `decode` on the way back, so the server only ever sees the encoded form. Every record declares whether the client's codec was applied, and a worker honours the declaration: a run written with a codec is executed only by a worker that has one, and a worker without it logs `ClientCodecMissingError` and leaves the run for another. Event data decodes by its sender's declaration, not the run's, so a client with a codec can send to a run created by one without. The `Codec` and `CreateCodec` types live in `@aikirun/types/infra/codec`, and `OpaquePayload` in `@aikirun/types/payload`.

  ```typescript
  const aiki = client({
  	url: "http://localhost:9876",
  	codec: ({ logger }) => ({
  		encode: async (payload) => encrypt(payload),
  		decode: async (payload) => decrypt(payload),
  	}),
  });
  ```

- **Run priority.** `.with("priority", n)` on a workflow version, integer 0 (highest) to 9 (lowest), default 5. It breaks dispatch ties among runs due in the same millisecond and never moves a run ahead of its due time. It follows the run through wakeups, retries, and event resumptions, travels through schedules like `retry` and `pool`, and a child run inherits it unless it sets its own.

  ```typescript
  const handle = await orderWorkflowV1.with("priority", 2).start(client, { orderId: "123" });
  ```

- **`awaiting_task_retry` run status.** A run whose task is waiting out a retry delay longer than the worker's inline wait budget is parked in `awaiting_task_retry` with `nextAttemptAt`, instead of staying `running`. The task-retry scanner queues it when the earliest task retry is due, and it can be cancelled while parked. Shorter delays are still waited out in place. Migration `0032` moves runs already in this situation and bumps their revision, so a worker still holding one is fenced out.

- **Hasher rotation announcements.** A `Hash` can carry `nextValue`, the hash under a rotation the hasher has been told about but has not switched to. The server matches it like `value` when deduplicating runs by reference and reusing schedules, but never stores it, so instances on either side of a rotation keep finding each other's records.

### Web UI

- **The dashboard works at phone width.** Below tablet width the sidebar floats over the page and closes after navigation; page and card padding shrink; the run detail header, tabs, and loading skeleton stay inside their cards; filter rows, member rows, and schedule rows wrap instead of collapsing; long IDs and names truncate or break instead of overflowing. iOS no longer zooms into form fields, and overscroll no longer triggers pull-to-refresh.

- **Awaiting Task Retry** appears as a status in the runs filter, badges, and timeline.

### Improvements

- **Run creation no longer serializes on the workflow row.** Concurrent starts of the same workflow used an upsert that locked the row and left dead tuples on every call; the workflow row is now looked up and inserted with `ON CONFLICT DO NOTHING`.

- **Bulk transitions lock rows in id order.** Every bulk update sorts its rows before writing, so daemons updating overlapping sets cannot deadlock each other.

- **Every daemon processes pages in bounded chunks.** Each polling daemon and the outbox publish, recover, and stall daemons split a page into `chunk.size` chunks and run `chunk.maxConcurrency` at a time (defaults 100 and 10), configurable per daemon.

- **Status-keyed indexes are partial.** The due-run and due-schedule indexes are keyed on the time column with a status predicate (migration `0029`), keeping them small on tables dominated by terminal rows.

- **Queue fills start at a random queue.** The in-memory and Redis subscribers begin each round-robin fill at a random position, so the first workflow and pool in a worker's list no longer wins every fill.

- **A child run keeps its own pool.** A child workflow that sets `pool` now runs there; previously the parent's pool overrode it. Without one of its own it inherits the parent's, as before. `priority` follows the same rule.

- **Schedules store their activation payload as one unit.** Input, input hash, and the codec and hasher declarations are written together, so a reused schedule never mixes one client's input with another's hash, and a schedule already recorded under the newer hash rotation is not rewritten. Due occurrences and the next run time are computed in a single walk of the spec.

- **Input hashing is cheaper.** `stableStringify`, on the path of every input hash, is about twice as fast on large inputs.

- **The dashboard deploys independently of a release.** The Deploy dashboard workflow takes an optional `ref` (blank for `main`, or a tag), so a dashboard-only fix ships without cutting a version. The hosted server stays on the last release, so a `main` deploy must not depend on unreleased server APIs.

### Bug Fixes

- **A task's first-run output matches its replay.** The value a task handler returns now goes through a JSON round trip before the workflow sees it, so a field that is `undefined` is absent on the first run as well as after a replay.

- **Two inputs differing only in a `Date` no longer hash the same.** `stableStringify` serialized any non-plain object as `{}`, so inputs that differed only in a `Date`, `Map`, or `Set` deduplicated into one run. It now throws for those values, which the compile-time check catches first in TypeScript.

### Documentation

- New **Inputs and Outputs** and **Priority** sections in the workflows doc, with the tasks and events docs linking to them. The schedules doc now lists `"skip"` as the default overlap policy, which is what the server has always done. The home page event snippet sends straight from the workflow version.

## 0.39.0

This release closes the race that could lose a wake-up signal on a waiting run, collapses the option builders into a single `with`, and lets a client bring its own input hasher. A run now carries a signal sequence, every write into a waiting state is guarded on it, and a terminal child run signals its parent the moment it finishes. `waitForStatus` becomes `wait`, resolving on whichever terminal status the run reaches. The dashboard and the website now share one design language. Six database migrations (`0022` through `0028`) ship with this release.

### Breaking Changes

- **The option builders collapsed into `with`.** Everything that took `.with().opt(path, value)` — workflow versions, tasks, workers, schedules, event senders, event multicasters — now takes `.with(path, value)` directly. Each call sets one option and returns a copy; the original is unchanged.

  ```typescript
  // Before
  await notify.with().opt("trigger", { type: "delayed", delay: { seconds: 5 } }).start(client, input);

  // After
  await notify.with("trigger", { type: "delayed", delay: { seconds: 5 } }).start(client, input);
  ```

  The builder types (`WorkflowBuilder`, `TaskBuilder`, `WorkerBuilder`, `ScheduleBuilder`, `EventSenderBuilder`, `EventMulticasterBuilder`) are gone. Setting an option about one particular run (`reference`, `trigger`) on a workflow version returns a `WorkflowVersionStart` — that single start and nothing else. A schedule or a worker will not accept it: a schedule mints its own starts, and a worker executes runs that already exist.

- **Schedules no longer take `workflowRun.*` option paths.** A schedule's `with` sets `ScheduleActivateOptions` only. The runs it fires carry the options of the workflow version handed to `activate` — configure those with the workflow's own `with`.

- **`waitForStatus` is now `wait`, and any terminal status resolves it.** On run handles and child-run handles. There is no target status argument and no `"run_terminated"` outcome — the result carries the terminal state, and `state.status` says which. Without `timeout` or `signal` options the wait always succeeds, so you can go straight to the state.

  ```typescript
  // Before
  const result = await handle.waitForStatus("completed");
  if (result.success) console.log(result.state.output);

  // After
  const result = await handle.wait();
  if (result.state.status === "completed") console.log(result.state.output);
  ```

- **Manual task writes are completion-only.** `task.setStateV1` writes a completed or failed state onto an existing task named by `id`; the `type: "new"` variant that minted a task on the fly is gone, along with `TaskSetStateRequestNew` and `TaskSetStateRequestExisting`. The write is validated against the task state machine and rejected once the run itself has terminated.

- **The cancelled state's `reason` is now `explanation`.** On `WorkflowRunStateCancelled`.

- **Run records carry their waits differently.** `WorkflowRunRecord` gains `signalSequence` and a record-level `childWorkflowRunWaits` map keyed by child run id; `ChildWorkflowRunInfo.waits` and the `ChildWorkflowRunWait*` types are gone. This affects code reading run records directly.

- **The API contract moved to hash objects and sequence guards.** `workflowRun.createV1` and `schedule.activateV1` take a `Hash` (`{ value, deprecatedValues? }`) instead of a string, `activateV1` requires `workflowRunInputHash` (the client computes it now), a `transitionStateV1` into a waiting state requires `expectedSignalSequence`, and the multicast procedures return a result body. Upgrade the server and SDKs together.

- **Renamed and removed types.** `WORKFLOW_RUN_SCHEDULED_REASON` is now `WORKFLOW_RUN_SCHEDULED_REASONS`, `WorkflowDefinitionStartOptions` is gone (a version's defaults are plain `WorkflowRunOptions`), and `TerminalWorkflowRunState` takes an `Output` type parameter.

### New Features

- **Bring your own input hasher.** `client({ hasher })` accepts a custom hasher for workflow and task input hashing; the built-in SHA-256 hasher remains the default. A `Hash` can carry `deprecatedValues` — prior hashes that still identify the same definition — and the server accepts a deprecated hash when starting a run or activating a schedule, so a hash algorithm can change without breaking replay or run deduplication. A worker resolves the hasher bound to each run's recorded hash before executing it.

- **Event multicast reports per-run outcomes.** `events.<name>.send(...)` and `sendByReferenceId(...)` on a workflow version resolve with `{ sentIds, failedIds }` instead of `void`, so one unreachable run no longer hides which of the others got the event.

### Web UI

- **The dashboard wears the marketing site's design language.** New theme, typography, sidebar, and status treatment, and a reworked execution tab on the run detail page. Routes are unchanged; a set of dead components was removed along the way.

- **The website landing page was redesigned**, and the dashboard demo was re-recorded on the new design — shipped as mp4/webm with a poster instead of a 7 MB gif.

### Improvements

- **Errors carry their own code and status.** SDK errors extend a new `AikiError` base with a stable `code` (`NOT_FOUND`, `CONFLICT`, …) and an HTTP `status`; `asAikiError(err)` narrows an unknown error to one. Server error handlers map them uniformly.

- **Terminal child runs signal their parents.** A delivery service wakes a waiting parent the moment its child reaches a terminal state, instead of the parent discovering it on its next poll.

- **Daemon names are pinned.** Daemons register kebab-case names (`process-imminent-scheduled-runs`, …) instead of inferring them from function names, so log and metric labels survive bundling. Worker logger metadata now separates `component` from `subComponent`.

### Bug Fixes

- **Lost wake-ups on event and child waits.** A signal landing while a run was writing its `awaiting_event` or `awaiting_child_workflow` state could be swallowed, parking the run until its timeout. Every write into a waiting state is now guarded on the run's signal sequence, so a concurrent signal forces the write to retry and observe it.

- **`runConcurrently` throws even when its first error settles as `null`.** Errors that cannot propagate to the caller are logged instead of vanishing.

### Documentation

- The workflows doc gains a state-transition table and an explanation of how cancellation behaves. The repository now has a Contributor License Agreement with a CI check.

## 0.38.0

A sleeping run can now be woken from the dashboard.

### Web UI

- **Wake a sleeping run.** A run's detail page shows a Wake action while the run is sleeping, alongside Pause, Requeue, and Cancel. It schedules the run immediately and cancels the pending sleep — the same early wakeup `handle.wakeup()` performs from the SDK.

## 0.37.1

A completed task read back through `task.getByIdV1` lost its `output` key when the task completed without an output, which failed the response contract.

### Bug Fixes

- **`task.getByIdV1` returns the `output` key on completed tasks.** The task read path returned the stored state column verbatim instead of normalizing it. Postgres drops `undefined` values on write, so a task that completed with no output came back as `{ status: "completed", attempts: 1 }` — no `output` key — and the response failed validation against the completed-state schema, which requires it. The state is now normalized on read, so `output` is present and `undefined`.

## 0.37.0

This release cuts the delay between creating a run and a worker starting it, and hardens the writes that guard a run's ownership. A run parked for immediate pickup now hands its timer to the priority queue the moment its transaction commits instead of waiting for a poll tick, and the standalone server always runs such a queue — Redis-backed when `REDIS_URL` is set, in-process otherwise. Outbox delivery gains a lease and a backoff on every publish outcome, so replicas stop re-offering batches another replica is already sending. Tasks get their own API namespace, with input stored once on the task row and detail fetched on demand. Task, child-run, and schedule-occurrence writes are now compare-and-set, and a stalled run can finally be requeued. Two vocabulary changes run through the whole surface: `shard` is now `pool`, and `awake` is now `wakeup`. Database migrations `0013` through `0021` ship with this release.

### Breaking Changes

- **`shard` renamed to `pool`.** A named group of workers is a pool, not a shard — nothing is partitioned by key. Migration 0014 renames the outbox column and converts the key in stored run and schedule options.

  ```typescript
  // Before
  await orderWorkflowV1.with().opt("shard", "us-east").start(client, input);
  myWorker.start(client, { shards: ["us-east"] });

  // After
  await orderWorkflowV1.with().opt("pool", "us-east").start(client, input);
  myWorker.start(client, { pools: ["us-east"] });
  ```

  Custom publishers and subscribers are affected too: `ReadyWorkflowRun.shard` is now `pool`, `SubscriberContext.shards` is now `pools`, and the claim request's `shards` filter is now `pools`.

- **`handle.awake()` renamed to `handle.wakeup()`.** The lexeme is unified on "wakeup" across the surface: the sleeping state's `awakeAt` is now `wakeupAt`, and the scheduled reason `awake_early` is now `wakeup_early`. Migrations 0013 and 0015 rename the columns and convert the stored state JSON.

  ```typescript
  // Before
  await handle.awake();
  if (run.state.status === "sleeping") console.log(run.state.awakeAt);

  // After
  await handle.wakeup();
  if (run.state.status === "sleeping") console.log(run.state.wakeupAt);
  ```

- **Task write endpoints moved to the task API.** `workflowRun.transitionTaskStateV1` is now `task.transitionStateV1` and `workflowRun.setTaskStateV1` is now `task.setStateV1`. In the new requests `id` names the task and `workflowRunId` names the run. The request and response types moved from `@aikirun/types/workflow/task` to `@aikirun/types/api/task`.

  ```typescript
  // Before
  await client.api.workflowRun.transitionTaskStateV1({ type: "retry", id: runId, taskId, expectedWorkflowRunRevision, taskState });

  // After
  await client.api.task.transitionStateV1({ type: "retry", id: taskId, workflowRunId, expectedWorkflowRunRevision, taskState });
  ```

- **`TaskStateRunning` no longer carries `input`**, and `TaskState` is generic over `Output` only. Task input is written once to the task row instead of into every running-state transition; a create request carries `input` and `inputHash` at the top level and no `attempts` (the server sets the first attempt to 1), and a retry request carries no input. The run record and the transitions listing no longer include task input — read it with `task.getByIdV1`.

  ```typescript
  // Before
  interface TaskStateRunning<Input> { status: "running"; attempts: number; input: Input }

  // After
  interface TaskStateRunning { status: "running"; attempts: number }
  ```

- **Run record collections are flat.** The one-field wrapper types are gone; each collection is a `Record<string, T[]>` keyed by address, and a child run's per-status waits live under `waits`.

  ```typescript
  // Before
  Object.values(run.taskQueues).flatMap((queue) => queue.tasks);
  child.childWorkflowRunWaitQueues["completed"].childWorkflowRunWaits;

  // After
  Object.values(run.tasks).flat();
  child.waits["completed"];
  ```

  `sleepQueues` → `sleeps`, `eventWaitQueues` → `eventWaits`, `childWorkflowRunQueues` → `childWorkflowRuns`. Migration 0016 renames the matching tables (`sleep_queue` → `sleep`, `event_wait_queue` → `event_wait`, `child_workflow_run_wait_queue` → `child_workflow_run_wait`).

- **Run options are split into what the run keeps and what the create call consumes.** `WorkflowRunOptions` holds `retry` and `pool` — the values read for the rest of the run's life. `WorkflowStartOptions` extends it with `trigger` and `reference`, which the create call turns into `scheduledAt` and a `reference_id` column. The row and the record now store only `WorkflowRunOptions`, and both runs and schedules expose the reference as a plain `referenceId`. `ScheduledWorkflowStartOptions` is deleted — a schedule stores the same `WorkflowRunOptions` for the runs it mints.

  ```typescript
  // Before
  run.options?.reference?.id;
  schedule.options?.reference?.id;

  // After
  run.referenceId;
  schedule.referenceId;
  ```

  The migration drops the `conflict_policy` column from both `workflow_run` and `schedule` (nothing read it) and strips `reference` and `trigger` from stored run options.

- **Creating a child run must present the parent's revision**, and input hashing moved to the caller. Naming a parent without proving your view of it no longer typechecks, so a worker that has already lost the run cannot create children.

  ```typescript
  // Before
  await client.api.workflowRun.createV1({ name, versionId, input, parentWorkflowRunId });

  // After
  await client.api.workflowRun.createV1({ name, versionId, input, inputHash, parent: { workflowRunId, expectedRevision } });
  ```

- **Scheduled and queued reasons changed.** `WorkflowRunScheduledReason` drops `retry`, `task_retry`, and `wakeup` — nothing produced them and the validator rejected them from every origin — and gains `redelivery`. `WorkflowRunQueuedReason` gains `event_wait_timeout` and `child_workflow_wait_timeout`, so a wait that times out no longer claims an event arrived. Renames across both unions: `resume` → `resumption`, `awake` → `wakeup`, `awake_early` → `wakeup_early`, `recovered` → `recovery`. The optimistic scheduled transition request narrows to reasons `event | child_workflow`, and `stalled` moves from the optimistic to the pessimistic branch of `transitionStateV1`. Migration 0015 converts the reasons already stored in the transition history.

- **The state machine rejects `stalled → queued`.** Every path into `queued` mints the run's outbox row in the same transaction, so honoring the direct edge would have produced a queued run with no row — invisible to publish, claim, recovery, and the retention sweep alike. Requeueing a stalled run is `stalled → scheduled` with reason `redelivery`.

- **`Publisher` contract changed** — only relevant if you implement a custom queue adapter. `publishReadyRuns` is now `publishRuns`, and each result bucket is an object wrapping its `runs` array so a bucket can later carry facts about itself without breaking implementations again.

  ```typescript
  // Before
  publishReadyRuns(runs): Promise<PublishRunsResult>;
  type PublishRunsResultBucket = Array<{ run: ReadyWorkflowRun }>;

  // After
  publishRuns(runs): Promise<PublishRunsResult>;
  interface PublishRunsResultBucket { runs: Array<{ run: ReadyWorkflowRun }> }
  ```

- **`TimerPriorityQueue` contract changed** — only relevant if you implement a custom timer queue. The contract now speaks one currency, rank: a `TimerEntry` no longer carries `dueAt`, and a wake carries the batch's minimum rank. `null` replaces the `0` sentinel, since rank `0` is a real value.

  ```typescript
  // Before
  interface TimerEntry { type: TimerType; id: string; dueAt: number; rank: number }
  popDue(maxRank: number, limit: number): Promise<DueTimer[]>;
  peekNextRank(): Promise<number | null>;
  createSignalWaiter(): TimerSignalWaiter;                    // wait(): Promise<number>

  // After
  interface TimerEntry { type: TimerType; id: string; rank: number }
  popDue(params: { maxRank: number; limit: number }): Promise<DueTimer[]>;
  peekNext(): Promise<{ rank: number } | null>;
  createWaiter(): TimerPriorityQueueWaiter;                   // wait(): Promise<{ rank: number } | null>
  ```

  Closing a waiter is now part of the contract: it resolves a parked wait with `null`. `TimerPriorityQueueContext.signal` is optional.

- **`timerPriorityQueue` moved from `ServerRuntimeParams` to `ServerParams`**, so the request handler and the runtime share one queue and both halves can enqueue.

  ```typescript
  // Before
  server({ db, runtime: { publisher, timerPriorityQueue } });

  // After
  server({ db, timerPriorityQueue, runtime: { publisher } });
  ```

- **Redis configuration is a single URL.** `REDIS_HOST`, `REDIS_PORT`, and `REDIS_PASSWORD` are replaced by `REDIS_URL`, whose presence is also the enable toggle — previously setting only `REDIS_PASSWORD` left the server silently running without Redis. Host, port, password, and db index all ride the URL, and TLS comes free through the `rediss://` scheme.

  ```typescript
  // Before
  redisSubscriber({ host, port, password, db });

  // After
  redisSubscriber({ url: "redis://:password@host:6379/0" });
  ```

- **Server runtime config: the publish daemon is renamed and the polling cadence relaxed.** `daemons.publishReadyRuns` is now `daemons.publishPendingOutboxEntries`, gaining `leaseDurationMs` (default 5s) and `republishBackoff.declinedBackoffMs` (default 30s). Default daemon intervals move from 1s to 10s and promoter lookaheads from 3s to 30s, because the request path now carries the latency — **a deployment with no timer priority queue will see slower pickup**; configure a queue or tighten the intervals. `StartDaemonsDeps.workflowRunPublisher` is now `publisher`.

- **Workflow identity now includes its source.** `source` (`user` or `system`) travels with name and version through the outbox, the claim request, the dispatch queue name, and the SDK registry, so Aiki's own workflows can no longer collide with yours. The dispatch queue name gains a source segment (`order-processing:1.0.0` → `user:order-processing:1.0.0`), the claim request sends a source per workflow, the schedule response returns one, and registry methods (`add`, `addMany`, `remove`, `removeMany`, `get`) take a source as their first argument. **The `aiki:` name prefix is gone** — source does the separating. Migration 0018 adds the outbox column, backfills it through each row's run, and rebuilds the claim index.

  Two consequences on upgrade: runs sitting in the old queue keys are returned to pending by the recovery daemon and republished under the new keys, and in-flight cancellation-cascade runs stall, because their rows still name `aiki:cancel-child-runs`. Renaming those rows would make them deliverable and then fail them on replay — a task's identity includes its name — so stalling is the better failure.

- **`WorkflowRunConflictError` renamed to `WorkflowRunReferenceConflictError`.** The conflict is on the run's reference, not the run.

- **`WorkflowRunListChildRunsRequestV1` fields renamed:** `parentRunId` → `id`, `status` → `childRunStatus`.

- **Executor-plumbing barrel exports removed from `@aikirun/workflow`:** `createEventSenders`, `createEventWaiters`, `workflowRunHandle`, `createReplayManifest`, and `createSleeper`. They had no consumers outside the package.

### New Features

- **A task API namespace with on-demand detail.** `task.getByIdV1({ id })` returns the task record — input from the row, options, and the latest state — in one query that joins the task to its run and to its latest transition. Because task input now lives on the task row, a *finished* task's input is readable for the first time; previously it was buried in the running state and dropped at the first terminal transition.
- **Requeue a stalled run.** Requeue rides the scheduled route the same way Resume does: `stalled → scheduled`, due immediately, reason `redelivery`. The scheduled-runs producer then promotes the run and mints a fresh `pending` outbox row, so the producers remain the only writers of outbox rows and the requeued run gets the full `maxAgeMs` again — a new delivery episode, not a resumed one. It charges no execution attempt.
- **The standalone server always runs a timer priority queue** — Redis-backed when `REDIS_URL` is set, in-process otherwise. Previously the choice was Redis or nothing, and a no-Redis deployment fired every timer (sleeps, retries, schedules, wait timeouts) up to one scan interval late. Multi-instance deployments should still use Redis: per-instance in-process queues hold the same timers, so all instances wake at the deadline and one transition wins while the rest match nothing — correct, but duplicated.
- **Eager creation-time promotion of imminent runs.** The request that parks a due-soon run already knows what the poll would later rediscover, so the parking write hands the timer to the priority queue itself and the poll becomes a backstop. Pickup drops from a poll tick to under 100ms. The add fires strictly after commit — a rolled-back run must not wake the consumer — via a new `onCommit` hook on transaction repositories, and is not awaited, because a failed add costs latency only. Runs due beyond a lookahead window are skipped; the window is the new `ServerHandlerConfig.imminentRuns.lookaheadWindowMs` (default 30s) on `ServerHandlerParams.config`.
- **An exportable timer priority queue conformance suite.** The tests that define what the server expects from a queue now ship from `@aikirun/testing/infra/timer` as `timerPriorityQueueTestSuite`, taking the caller's test framework and a per-test lifecycle combinator as arguments. bun:test, vitest, and jest all satisfy the `{ describe, test, expect }` shape structurally. Aiki's own in-memory and Redis adapters bind it in their own packages, so the published tests and the enforced tests cannot drift. It certifies pop ordering, due cutoffs, and waiter wake semantics — not durability, reconnects, or concurrent consumers, which stay the implementer's job.
- **`WorkflowRunRecord` exposes `source`,** and schedules return their workflow's source. The activate request still does not take one: the server pins new schedules to `user`, so a client cannot write into Aiki's half of the namespace.

### Web UI

- **Task cards fetch their detail on open.** Every card expands now, showing Input, Output or Error, and Options. The detail query's key includes the task's status and attempts from the polled run record, so an open card refetches exactly when the poll sees the task change, and an unchanged task never refetches.
- **A Requeue button on the run page,** shown for stalled runs beside Cancel.
- **The timeline tells a wait timeout from an arrival** using the new `event_wait_timeout` and `child_workflow_wait_timeout` reasons, instead of joining the wait record to work it out. Rows written before the split are still classified the old way.
- Reference badges on runs and schedules read the new `referenceId` field, and the schedule metadata row shows **Pool** where it showed Shard.

### Improvements

- **A publish pass leases the rows it takes.** Every server replica scanned the same pending outbox rows on every tick and offered the same runs to the broker. The revision compare-and-set made the duplicates harmless, but each one was a wasted broker send, and a pass that died mid-send left nothing behind to time a retry against. A pass now marks the rows it took as not due again for `leaseDurationMs` (default 5s) before offering them, so the other replicas skip them. Nothing has to repossess an expired lease — the row simply becomes due again, and the duplicate send that follows is absorbed the same way it always was.
- **A backed-off row costs the delivery scan nothing.** The scan has to do two things at once: skip rows whose retry time has not arrived, and take the first N of the rest in dispatch order. A timestamp column could serve one or the other, not both — so with the broker down, every tick walked the entire pending set just to skip it. The retry time is now stored in the same units as the dispatch order (`next_publish_attempt_at` becomes `next_publish_attempt_rank`, migration 0017), which lets one index serve both: the scan reads from the front, everything it meets is due and already in order, and it stops at the limit. The row's own `rank` is left untouched, so a broker backoff can never reorder a run or hide it from the workers that poll for work directly.
- **Every publish outcome now schedules its retry.** Previously only `published` wrote anything, so a `deferred`, `failed`, or `declined` row was re-offered on the very next tick: failing publishes had no backoff, and the retry time a transport returned for a deferred run was ignored. `deferred` now honors the transport's time, `failed` follows the age-derived curve, and `declined` waits a fixed `declinedBackoffMs` — a decline is a routing gap that clears by external change, not a struggling dependency to back off from.
- **The timer queue wakes the consumer only on a new earliest.** A timer that is not the new front is already covered by the wake the consumer has scheduled, so backstop re-adds — the bulk of all adds — now stay silent, removing a wake plus a round-trip each on the Redis adapter.
- **Polling daemons keep a minimum gap and jitter it.** A tick that runs longer than the interval used to leave a negative delay, so the daemon scanned again immediately — hitting the database hardest exactly when it was slowest. The floor is 20% of the interval and the jitter is ±10%, which also drifts daemons that started together out of lockstep.
- **A checked run revision is pinned through commit.** Task transitions and child creation check the revision without incrementing it, so they now hold a share lock on the run row until commit. The share lock does not block other checkers — parallel task writes in one session still proceed together — and only blocks a run transition, which writes the run row exclusively.
- **Reading a run record takes 6 queries in 2 steps** instead of 11 in 5: the header joins run, workflow, and latest state, and each collection read joins its own states. The cancel, stall, and release updates return the values they already knew instead of re-reading rows inside their own transaction, and every query selects only the columns its callers use.
- **Namespace filters live in the repository.** Namespaced methods take a filter object that includes the namespace (`getById({ namespaceId, id })`) so it cannot be forgotten, and cross-namespace methods take a `DaemonContext` first, so only daemons can call them.

### Bug Fixes

- **A cron schedule's timezone is now stored.** It was accepted by the API and hashed into the definition, but the table had no column for it, so every read rebuilt the spec without it and the daemon parsed the expression in the server's default zone. Nothing failed; the schedule just fired at the wrong time. A new nullable `cron_timezone` column fixes it going forward — existing rows cannot be backfilled, because the value was never stored, and keep firing in the server's default zone until re-activated.
- **Two impossible schedule rows no longer become dangerous specs.** A cron row with no expression used to read back as `expression: ""`, which throws inside the daemon, and an interval row with no interval as `everyMs: 0`, which blocks the occurrence computation loop. A check constraint now pairs each schedule type with its spec columns, and the row-to-domain mapper throws on a missing column instead of defaulting.
- **A stalled schedule pass can no longer un-skip an occurrence.** The occurrence update matched on the schedule id alone, so a pass that computed a `nextRunAt` and then stalled could commit it after a later pass had already moved the schedule forward — leaving the schedule due again and, if the active run finished first, creating a run for an occurrence the `skip` overlap policy had already dropped. Each update now carries the `nextRunAt` it read and applies only if the row still holds it.
- **Task writes no longer overwrite each other from stale reads.** Each writer — the task state machine, `setTaskState`, and the stale-task discard on cancel/stall/retry — read a task, validated the transition, then wrote with a filter of `(id, workflowRunId)`, which applied regardless of what the row held by then; a discard could land on a task that had just completed. `(status, attempts)` is a complete version key for a task (the only transition that keeps the status is a retry, which bumps attempts), so every write now carries the read-time pair and throws `TaskStateConflictError` (409) when it matches nothing. The discard path appends history only for the ids it actually discarded.
- **A task can no longer be read or written across tenants.** The task write endpoints verified the caller's run but then fetched the task by bare id, so a caller holding any run of their own could transition a foreign tenant's task. The repository methods now require `workflowRunId` alongside `id`, and `getByIdV1` joins through the run filtered by the caller's namespace, making a foreign task indistinguishable from a missing one.
- **Cancelling runs by id no longer touches other namespaces.** The ids fed a namespace-blind bulk update, while the read that appends the cancel transition was namespace-scoped — so a foreign run ended up cancelled with its latest recorded transition still describing the old state. The daemon path that cancels by its own query keeps a global variant.
- **Cancelling a run finalizes its active sleep.** The `sleeping → cancelled` transition now cancels the sleep row the same way an early wakeup does, and both bulk cancel paths do the same beside their task and outbox cleanup.
- **`waitForStatus` honors its timeout as wall-clock time.** The budget was approximated as `ceil(timeout / interval)` poll attempts, so API latency stretched the wait past what was asked for. The loop now tracks a deadline, caps its last sleep to the remaining budget so exactly one final poll happens at the deadline, and logs and tolerates a failed poll instead of ending the wait.
- **Blocking Redis connections gate their first command on the ready handshake.** The timer waiter's duplicated connection and the subscriber's connection both disable the offline queue, so a command sent before the connection's first ready event failed instead of queueing — every server boot logged a transient `Due timers consumer failed, will retry`. Only the first command is gated; a mid-run drop still fails fast into the caller's retry loop.
- **Timers popped from the priority queue are deduplicated** before the consumer acts on them.

### Documentation

- **New Stalled Runs architecture page** — what stalling means, why nothing retries it automatically, how to requeue, and the `maxAgeMs` knob. The run-states list gains its missing `stalled` entry and the server daemon table its missing retention-sweep row.
- The Sharding section is now **Worker Pools**, framed around which part of your fleet should execute a workflow rather than partitioning.
- Redis docs, compose files, and env examples document the single `REDIS_URL` variable. The Redis adapter README's quick-start example, which passed the subscriber factory to itself, now shows a valid call.
- CONTRIBUTING documents the full integration-test service setup: `bun run test:integration` now always needs a local Redis, where previously only one CI matrix row did.

## 0.36.0

This release reworks how the server delivers ready runs to workers and how it gives up on runs it cannot deliver. Delivery now flows through a single claimable state: a recovery daemon returns in-flight outbox rows to the claimable pool and releases a dead worker's run back to `queued`, while a run that stays undelivered past a configurable age moves to a new `stalled` state instead of being re-offered on a timer without end. Broker re-publishing now backs off by the run's age rather than retrying on every poll. The release also renames several server daemons and worker config keys for clarity, and closes a database connection that leaked on shutdown.

### Breaking Changes

- **Worker config `workflowRun.spinThresholdMs` renamed to `workflowRun.maxInlineWaitMs`.** This is the retry delay below which a task waits inline rather than transitioning to `awaiting_retry`; the new name states the bound directly.

  ```typescript
  // Before
  worker({ workflows, config: { workflowRun: { spinThresholdMs: 10 } } });

  // After
  worker({ workflows, config: { workflowRun: { maxInlineWaitMs: 10 } } });
  ```

- **Server runtime config: daemons renamed and the outbox sweep split in two.** Only relevant if you override `ServerRuntimeConfig`. The imminent daemons' `imminenceThresholdMs` is now `lookaheadWindowMs`; `imminentRetryableTaskRuns` is now `imminentRetryableTasks`; `imminentRecurringWorkflows` is now `imminentRecurringRuns`. The old `republishStaleRuns` daemon is replaced by two daemons, and `publishReadyRuns` gains a `republishBackoff`.

  ```typescript
  // Before
  {
    imminentScheduledRuns: { imminenceThresholdMs: 3_000, /* ... */ },
    imminentRetryableTaskRuns: { /* ... */ },
    imminentRecurringWorkflows: { /* ... */ },
    publishReadyRuns: { intervalMs: 1_000, limit: 1_000 },
    republishStaleRuns: { claimMinIdleTimeMs: 90_000, /* ... */ },
  }

  // After
  {
    imminentScheduledRuns: { lookaheadWindowMs: 3_000, /* ... */ },
    imminentRetryableTasks: { /* ... */ },
    imminentRecurringRuns: { /* ... */ },
    publishReadyRuns: {
      intervalMs: 1_000,
      limit: 1_000,
      republishBackoff: { baseDelayMs: 5_000, maxDelayMs: 300_000 },
    },
    recoverOverdueOutboxEntries: { claimIdleTimeoutMs: 90_000, /* ... */ },
    stallUndeliverableRuns: { maxAgeMs: 24 * 60 * 60 * 1_000, /* ... */ },
  }
  ```

- **Exported constant `DEFAULT_CLAIM_MIN_IDLE_TIME_MS` renamed to `DEFAULT_CLAIM_IDLE_TIMEOUT_MS`.** It names the idle time after which the server treats a claimed run as abandoned and makes it claimable again.

- **`Publisher` contract changed** — only relevant if you implement a custom queue adapter. `publishReadyRuns` now returns `PublishRunsResult` (was `PublishResult`). Each bucket is now an array of `{ run }` objects rather than bare runs, `deferred` entries carry a `nextPublishAttemptAt`, and every bucket is optional.

  ```typescript
  // Before — PublishResult, all buckets required, bare runs
  { published: ReadyWorkflowRun[], deferred: ReadyWorkflowRun[], failed: ReadyWorkflowRun[], declined: ReadyWorkflowRun[] }

  // After — PublishRunsResult, all buckets optional, wrapped runs
  {
    published?: Array<{ run: ReadyWorkflowRun }>,
    deferred?: Array<{ run: ReadyWorkflowRun; nextPublishAttemptAt: number }>,
    failed?: Array<{ run: ReadyWorkflowRun }>,
    declined?: Array<{ run: ReadyWorkflowRun }>,
  }
  ```

- **`WorkflowRunClaimReadyRequestV1.previousClaimMinIdleTimeMs` removed** — only relevant if you implement a custom transport. The claim idle timeout is now a server setting (`recoverOverdueOutboxEntries.claimIdleTimeoutMs`) rather than a per-request field.

### New Features

- **New `stalled` run status for runs that cannot be delivered.** A run that sits undelivered past `maxAgeMs` (default 24 hours) — for example a `queued` run whose workflow has no worker to claim it — now moves to `stalled` instead of being re-offered without end. `stalled` is non-terminal and recoverable, not a failure: the run made no progress rather than failing, so it is kept distinct from `failed` and `cancelled` and holds no outbox row. The new `stallUndeliverableRuns` daemon performs the transition and discards the run's in-flight tasks.

### Web UI

- **New "Stalled" run-status chip** in the dashboard status filter, with its own gray tint and `⊡` glyph. The filter list is now derived from the shared `WORKFLOW_RUN_STATUSES` set rather than a hardcoded array, so future statuses appear automatically.

### Improvements

- **Broker re-publishing now backs off.** When a run is published but no worker claims it, the server re-offers it to the broker on an age-derived schedule — the wait grows with how long the run has been trying to get through, clamped to `[baseDelayMs, maxDelayMs]` (defaults 5s–300s) — rather than re-publishing on every poll. Configure it under `publishReadyRuns.republishBackoff`.
- **A dead worker's run is recovered through `queued`, and the claim path is a single scan.** When a worker holding a run goes silent past `claimIdleTimeoutMs`, the `recoverOverdueOutboxEntries` daemon returns the run to `queued` (reason `recovered`) for another worker to claim, so a run with no live executor reports as `queued` rather than a phantom `running`. The claim API now scans only the single claimable state, dropping the previous multi-state stale-claim stealing.

### Bug Fixes

- **The database connection is now closed on server shutdown.** Previously it was never closed when the app stopped, leaking the connection. `CreateDatabase` now exposes a `close()` that the shutdown path calls.

## 0.35.0

This release renames a few worker and schedule APIs for clarity, makes the worker's claim-refresh cadence runtime-configurable, and adds a system theme picker to the dashboard. Workers now reclaim a freed slot immediately instead of waiting out the next poll.

### Breaking Changes

- **`worker.spawn()` renamed to `worker.start()`.** "spawn" wrongly suggested a child process; the call just begins execution and returns a handle. `WorkerSpawnOptions` is now `WorkerStartOptions`.

  ```typescript
  // Before
  const handle = myWorker.spawn(client);

  // After
  const handle = myWorker.start(client);
  ```

- **`schedule.delete()` renamed to `schedule.deactivate()`.** Deactivating a schedule stops it firing without erasing it. The `"deleted"` schedule status is now `"inactive"`, and the API method `schedule.deleteV1` is now `schedule.deactivateV1`.

  ```typescript
  // Before
  await handle.delete();
  await client.api.schedule.deleteV1({ id });

  // After
  await handle.deactivate();
  await client.api.schedule.deactivateV1({ id });
  ```

- **Worker config `workflowRun.heartbeatIntervalMs` renamed to `workflowRun.claimRefreshIntervalMs`.** The interval controls how often a worker refreshes its server-side claim on an executing run, so it now reads as a claim refresh rather than a heartbeat.

  ```typescript
  // Before
  worker({ workflows, config: { workflowRun: { heartbeatIntervalMs: 30_000 } } });

  // After
  worker({ workflows, config: { workflowRun: { claimRefreshIntervalMs: 30_000 } } });
  ```

- **Client and subscriber contracts renamed** — only relevant if you implement a custom transport or subscriber. `WorkflowRunApi.heartbeatV1` is now `claimRefreshV1`, and `WorkflowRunClaimReadyRequestV1.claimMinIdleTimeMs` is now `previousClaimMinIdleTimeMs`. A `Subscriber`'s `heartbeat` is now an object `{ send, intervalMs }` instead of a bare function.

  ```typescript
  // Before
  heartbeat?: (workflowRunId) => Promise<void>;

  // After
  heartbeat?: { send: (workflowRunId) => Promise<void>; intervalMs: number | (() => number) };
  ```

### Web UI

- **System theme picker in the dashboard.** Choose light, dark, or system. With no stored choice the dashboard follows the OS preference and tracks OS changes live. The schedules list reflects the rename above: the status reads **Inactive** and its action button is **Deactivate**.

### Improvements

- **Workers reclaim a freed slot immediately.** When a run finishes and capacity opens up, the worker re-polls for work right away instead of waiting out the next poll delay.
- **The claim-refresh interval is now runtime-configurable** through `claimRefreshIntervalMs` and read live from the config provider, rather than being a fixed constant.
- **New exports from `@aikirun/worker`:** `defaultWorkerConfig`, `asConfigProvider`, and the config-provider types (`ConfigProvider`, `ConfigProviderContext`, `CreateConfigProvider`).

### Bug Fixes

- **Replay no longer re-validates event data against its schema.** Event waiters return the recorded data directly. Previously a run could be forced to `failed` with a `SchemaValidationError` during replay; validating a producer's output on the consumer side was the wrong place to do it.
- **`runOnInterval` no longer schedules a timer when its abort signal is already aborted.**

### Documentation

- New docs site at **aiki.run**: a rewritten quick start, tab switchers for install / runtime / client transport, corrected schedule conflict-policy and identity docs, documented run options, a `CONTRIBUTING` guide, and an architecture diagram that now distinguishes claim refresh from subscriber heartbeats.

## 0.34.1

This release keeps a worker's server-side run claim alive on its own fixed cadence, independent of `heartbeatIntervalMs`, so a large heartbeat interval no longer lets a still-running claim be reassigned to another worker.

### Bug Fixes

- **Run claims no longer expire under a large `heartbeatIntervalMs`.** A worker keeps its server-side claim on an executing run alive on a fixed 30s cadence, derived from the ~90s reclaim threshold and independent of `heartbeatIntervalMs`. Previously the server keepalive rode on the configurable execution heartbeat and was throttled but never floored — setting `heartbeatIntervalMs` above the reclaim threshold let a still-running claim be treated as abandoned and picked up by a second worker.

### Improvements

- **`claimMinIdleTimeMs` is optional on the claim API.** The server fills the default (90s) when it's omitted.

## 0.34.0

This release changes how the database TLS connection is configured: the `DATABASE_SSL` flag is gone, TLS is now driven by the connection URL's `sslmode`, and a new `DATABASE_CA_CERT` lets you verify the server certificate against a private CA.

### Breaking Changes

- **`DATABASE_SSL` removed; TLS now driven by the connection URL's `sslmode`, with `DATABASE_CA_CERT` for private CAs.** The boolean `DATABASE_SSL` flag is gone. Enable TLS via the standard `sslmode` parameter on `DATABASE_URL`, and set `DATABASE_CA_CERT` (PEM contents) when you need to verify the server certificate against a private CA (e.g. DigitalOcean, RDS). When a CA cert is provided, the connection verifies with `rejectUnauthorized: true`.

  ```bash
  # Before
  DATABASE_URL=postgresql://user:password@host:5432/aiki
  DATABASE_SSL=true

  # After — enable TLS via the URL, verify against a private CA if needed
  DATABASE_URL=postgresql://user:password@host:5432/aiki?sslmode=require
  DATABASE_CA_CERT="-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----"
  ```

  This affects the `DATABASE_*` env vars across `.env.example`, both `docker-compose.yml` files, the release workflow, and the installation docs. Update any deployment that set `DATABASE_SSL`.

## 0.33.0

This release ships a self-contained `aiki` binary for hosting the server without Node, Bun, or Docker, and reshapes schedules around a reference-first identity model — schedules are now identified by reference, with per-run retry and shard options.

### New Features

- **Retry and shard options for scheduled runs.** A schedule can now set the retry policy and shard for every run it fires, via the builder's `workflowRun.*` paths. When you set nothing, each fired run inherits the workflow's declared `retry` default; a schedule-level override replaces it.

  ```typescript
  await everyFiveSeconds
    .with()
    .opt("reference.id", "my-correlation-xxx")
    .opt("workflowRun.retry", { type: "exponential", maxAttempts: 3, baseDelayMs: 1_000 })
    .opt("workflowRun.shard", "eu")
    .activate(client, notify, "This is a reminder");
  ```

- **Prebuilt `aiki` binary in every release.** A single self-contained executable — its own runtime, no Node, Bun, or Docker — carrying the `migrate` and `server` commands. Download it from the release, put it on `PATH`, and run `aiki migrate apply` then `aiki server start`.

- **Per-package migration bins.** `aiki-server` and `aiki-iam` each ship their own migrate CLI (`aiki-server migrate apply`), replacing the single `aiki migrate apply --package <name>` entrypoint. SDK users no longer need `@aikirun/cli` as a devDependency.

- **`--env-file` for the standalone server.** Both `migrate` and `server` commands read config from the environment; pass `--env-file <path>` to load it from a file instead.

### Web UI

- Reworked the runs list and sidebar layout; polished run and schedule metadata rows and runs-list back navigation.
- Overhauled the schedules list page.

### Improvements

- **`PathFromObject` treats union-typed properties as atomic leaves.** Builder `.opt()` paths (schedules, etc.) no longer descend into the branches of a union, discriminated union, or optional union — the whole union is set as one value.
- Migration apply is decoupled from the filesystem via a pluggable migration source, so migrations can be embedded in the `aiki` binary.
- The app-server boot function was extracted (`startAppServer` now takes config), and a sensible local CORS default was added.
- The `sha256` helpers are now documented as content-addressing hashes — fingerprints and high-entropy secrets only, never user passwords.

### Bug Fixes

- **Prototype pollution guard** — object merge and overrider now skip own `__proto__` keys.
- **Open-redirect fix** — the dashboard auth redirect param is resolved against the origin to close a bypass.
- **LIKE-pattern escaping** — backslashes in the workflow-name prefix filter are now escaped.

### Breaking Changes

- **Schedule `input` renamed to `workflowRunInput`** — in the activate request and the `Schedule` type.

  ```typescript
  // Before
  { workflowName, workflowVersionId, input, spec, options }
  // After
  { workflowName, workflowVersionId, workflowRunInput, spec, options, workflowRunOptions }
  ```

- **`ScheduleReferenceOptions` renamed to `ScheduleReference`** — the `Options` suffix was dropped from the reference identity type.

- **Schedule conflict policies changed** from `["upsert", "error"]` to `["error", "return_existing"]` (default `error`). Re-activating with the same reference id now either errors or returns the existing schedule; definitions are immutable (no upsert or redefine). This is the reference-first schedule identity model: reference is identity, definition hash is the idempotency key.

- **CLI and db-script reshape (ops-facing):**

  ```bash
  # Before                                    # After
  npx aiki migrate apply --package server  →  npx aiki-server migrate apply
  bun run db:migrate:server                →  bun run db:migrate:apply:server
  bun run db:migrate:iam                   →  bun run db:migrate:apply:iam
  ```

## 0.32.0

This release makes Aiki self-hostable from published container images — no clone, no local build — and fixes workflow replay to stop re-validating already-persisted outputs.

### New Features

- **Official container images on GitHub Container Registry.** `ghcr.io/aikirun/server`, `ghcr.io/aikirun/dashboard`, and `ghcr.io/aikirun/cli` are published per release, multi-arch (amd64 + arm64). The standalone stack now runs from a one-command download instead of a clone:

  ```bash
  mkdir aiki && cd aiki
  curl -fsSL https://github.com/aikirun/aiki/releases/latest/download/docker-compose.yml -o docker-compose.yml
  # add a .env with DATABASE_URL, then:
  docker compose up -d
  ```

  The stack runs a migrate container first — driven by `AIKI_MIGRATE_PACKAGES` (default `server`, plus `iam` when `AIKI_SERVER_AUTH_SECRET` is set) — then starts the server once it completes.

- **`aiki migrate list --package <server|iam>`.** Lists the migrations a package ships, reading its migration journal without connecting to a database.

- **The dashboard Docker image is configured at runtime.** nginx in the image serves the SPA and reverse-proxies API calls to `AIKI_SERVER_UPSTREAM_URL`, read at container start. Browser traffic stays same-origin, so the image needs no CORS setup.

### Bug Fixes

- **Workflow replay no longer re-validates already-persisted task and child-workflow outputs.** An output is validated against its schema when it's produced, before it's persisted. On replay, the stored output is now returned as-is rather than re-parsed. Re-parsing was unsafe: a validator that mutates its value (e.g. appends to a string) would double-apply on every replay, and a schema that changed after the run was persisted could falsely reject a previously-valid output.

### Improvements

- **Unsupported database providers fail fast.** Configuring a not-yet-implemented provider (`sqlite`, `mysql`) now throws synchronously when the database is constructed, instead of erroring later on first use.
- **`/capabilities` reports the running server version.** The response gained a `version` field.

### Breaking Changes

- **The standalone compose stack no longer defaults `CORS_ORIGINS`.** It was `http://localhost:9851`; both compose files now leave it empty. It's optional behind the dashboard image's proxy, but a **cross-origin** dashboard (e.g. a static-host build) must now set `CORS_ORIGINS` on the server explicitly.

- **Dashboard image: the `VITE_AIKI_SERVER_URL` build arg is replaced by the `AIKI_SERVER_UPSTREAM_URL` runtime env.** The prebuilt image no longer bakes the server URL at build time:

  ```bash
  # Before — server URL baked at build time
  docker build --build-arg VITE_AIKI_SERVER_URL=http://your-server:9850 -t dashboard .

  # After — read at container start
  docker run -p 9851:9851 -e AIKI_SERVER_UPSTREAM_URL=http://your-server:9850 ghcr.io/aikirun/dashboard:<version>
  ```

  Building the dashboard for a **static host** still uses `VITE_AIKI_SERVER_URL` at build time — that path is unchanged.

- **Self-hosting pulls published images instead of building from a clone.** Download the compose file from a release (`releases/latest/download/docker-compose.yml`) rather than `git clone`. A build-from-source compose override remains for contributors.

### Documentation

- Rewrote the installation guide's self-hosting section for the image/compose flow, and added workflow-versioning docs.

## 0.31.0

This release centers on a rework of runtime configuration and teardown. Config is now a snapshot-based provider shared by the server, worker, and endpoint; the server runtime tears down through a single abort signal; and `start()`/`spawn()` return synchronously.

### New Features

- **Pluggable runtime config for `@aikirun/worker` and `@aikirun/endpoint`.** Workers and endpoints join the server's config-provider model. The `config` field on `worker()`, `endpoint()`, and `server({ runtime })` accepts either a plain overrides object (deep-merged onto defaults) or a provider:
  - `staticWorkerConfigProvider(overrides?)` — worker config fixed at spawn (`maxConcurrentWorkflowRuns`, `gracefulShutdownTimeoutMs`, `workflowRun.heartbeatIntervalMs`, `workflowRun.spinThresholdMs`).
  - `dynamicWorkerConfigProvider({ initial?, refresh, refreshIntervalMs })` — reloads worker config on a timer so an operator can retune a running worker without redeploying; the loop runs off the teardown signal, and a failed refresh keeps the last-good snapshot with jittered backoff.
  - `staticEndpointConfigProvider(overrides?)` — endpoint config fixed at construction (`signatureMaxAgeMs`, `workflowRun.heartbeatIntervalMs`, `workflowRun.spinThresholdMs`).

### Bug Fixes

- **Server graceful shutdown no longer hangs when `gracefulShutdownTimeoutMs <= 0`.** Previously a non-positive timeout (a value the config accepted) made `runtime.stop()` `await` the daemon drain with no bound, so a busy or stuck daemon could block shutdown indefinitely. A non-positive timeout now means "shut down immediately" — `stop()` returns without waiting. A positive timeout bounds the drain wait and logs a warning if it elapses. (The worker's shutdown already guarded on `> 0` and was not affected.)

### Improvements

- **Single abort signal for runtime teardown.** The server runtime creates one `AbortController` and threads its signal through every daemon, the publisher, the timer-priority queue, and the config refresh loop. `stop()` aborts once and waits (bounded) for everything to unwind via a single `daemonsPromise`. Per-component `AbortController`s, the daemons handle's `stop()`, the config provider's `stop()`, and `Subscriber.close()` are all gone — components clean up off the injected signal. A runtime that fails to start is caught and logged (`"Server runtime failed to start"`) instead of rejecting, and `stop()` is still safe to call.
- **Config is read as a snapshot, not by path.** `ConfigProvider` now exposes a `.config` snapshot and `.scope(key)` narrowing in place of `.get("a.b.c")` string-path reads. Polling daemons re-read `configProvider.config` each cycle, so dynamic changes still take effect live.
- **Server config is deep-merged, not schema-parsed.** `ServerRuntimeConfig` is now a plain interface with a `defaultServerRuntimeConfig` constant; overrides are deep-merged via the new `merge` / `DeepPartial` utilities in `@aikirun/lib/object`. This drops the `arktype` dependency and the `parseServerConfig` step — note that invalid config values are no longer rejected at runtime.
- **Dynamic config no longer blocks startup.** The dynamic provider starts on `initial`/defaults and refreshes in the background; previously the first refresh ran (and was awaited) before startup could complete.
- **Fewer microtasks on the workflow hot path.** `workflowRunHandle()` and `childWorkflowRunHandle()` return synchronously when handed a run record, returning a promise only when a run must be fetched by id. Workflow-run heartbeats moved from a fixed `setInterval` to a self-rescheduling `setTimeout`.
- **Persisted retry strategy takes precedence.** At execution time a workflow run's persisted retry strategy now wins over the strategy defined on the workflow version.

### Breaking Changes

- **`runtime.start()` and `worker.spawn()` are now synchronous.** Both return a handle directly instead of a `Promise`; startup happens in the background and `stop()` stays async.
  ```typescript
  // Before
  const runtimeHandle = await aikiServer.runtime.start();
  const workerHandle = await worker({ workflows: [trialV1] }).spawn(client);

  // After
  const runtimeHandle = aikiServer.runtime.start();
  const workerHandle = worker({ workflows: [trialV1] }).spawn(client);
  ```
- **`server()` moves `cache` and `iam` under a `handler` key.** They were top-level fields; the new `ServerHandlerParams` groups them.
  ```typescript
  // Before
  server({ db, cache, iam, runtime: { ... } });

  // After
  server({ db, handler: { cache, iam }, runtime: { ... } });
  ```
- **`retry` is now a top-level field on task and workflow definitions.** It was nested under `options`; the `TaskDefinitionOptions` and `WorkflowDefinitionOptions` types are removed.
  ```typescript
  // Before
  task({ name, handler, options: { retry: { type: "exponential", maxAttempts: 3, baseDelayMs: 1000 } } });

  // After
  task({ name, handler, retry: { type: "exponential", maxAttempts: 3, baseDelayMs: 1000 } });
  ```
  The same change applies to `workflow.v("1.0.0", { handler, retry: { ... } })`.
- **`worker()` uses `config` instead of `options`.** The `options` field (`WorkerDefinitionOptions`) is replaced by a `config` field accepting either a `WorkerConfigOverrides` object or a config provider (`staticWorkerConfigProvider` / `dynamicWorkerConfigProvider`). Config is no longer overridable at spawn time — only `shards`, `reference`, and the like remain on `WorkerSpawnOptions`.
  ```typescript
  // Before
  worker({ workflows, options: { maxConcurrentWorkflowRuns: 10 } });

  // After
  worker({ workflows, config: { maxConcurrentWorkflowRuns: 10 } });
  ```
- **`endpoint()` uses `config` instead of `options`.** The `options` field (`EndpointOptions`) is replaced by a `config` field accepting either an `EndpointConfigOverrides` object or a config provider (`staticEndpointConfigProvider`).
  ```typescript
  // Before
  endpoint({ workflows, client, secret, options: { signatureMaxAgeMs: 30_000 } });

  // After
  endpoint({ workflows, client, secret, config: { signatureMaxAgeMs: 30_000 } });
  ```
- **Server config provider exports renamed** (and `server({ config })` now also accepts a plain overrides object, not only a provider; the dynamic variant gained an optional `initial`):
  - `ServerConfig` → `ServerRuntimeConfig`
  - `ServerConfigOverrides` → `ServerRuntimeConfigOverrides`
  - `dynamicConfigProvider` → `dynamicRuntimeConfigProvider`
  - `staticConfigProvider` → `staticRuntimeConfigProvider`
- **The `ConfigProvider` contract moved and changed shape.** Import from `@aikirun/lib/config`; `@aikirun/types/infra/config` is removed. `get(path)` is replaced by `config` + `scope(key)`, `CreateConfigProvider` is now synchronous (no `Promise` return), its context carries a required `signal`, and the provider's `stop()` method is gone (teardown is via the signal). Only affects code implementing a custom provider.
- **The `signal` option replaces `abortSignal`** across the public async APIs:
  ```typescript
  // Before
  await delay(1000, { abortSignal });
  await withRetry(fn, strategy, { abortSignal }).run();          // type: WithRetryOptions
  await handle.waitForStatus("completed", { abortSignal });

  // After
  await delay(1000, { signal });
  await withRetry(fn, strategy, { signal }).run();               // type: RetryOptions
  await handle.waitForStatus("completed", { signal });
  ```
  The `WithRetryOptions` type is renamed `RetryOptions`.
- **Custom queue/timer adapters: signal in context, no `close()`.** `SubscriberContext`, `PublisherContext`, and `TimerPriorityQueueContext` now include a required `signal: AbortSignal`. On `Subscriber`, `close()` is removed (clean up off the signal) and `getReadyRuns(limit, options?)` drops its options argument — it is now `getReadyRuns(limit)`, taking its signal from the context.
- **`WorkflowExecutionOptions` renamed to `WorkflowExecutionConfig`** (exported from `@aikirun/workflow`).
- **Task and workflow `Input`/`Output` default to `void`.** The generics previously had no default. A task or workflow that declares no input schema/type can no longer be passed input; declare an input schema or type parameter to accept one.

### Build / Tooling

- **New `@aikirun/testing` package** (in-repo, not yet published). A fake `Client` whose every API endpoint is a mock with queued `.once(request, response)` expectations and a `verify()` that fails on unmet calls, exposed via `withFakeClient`. Includes fishery data factories for schedules, workflow runs, and tasks.
- Added SDK test coverage for tasks, schedules, the replay manifest, the due-timers consumer, the config provider, deep-merge, and `settleWithin`.

## 0.30.0

### New Features

- **Pluggable runtime config for `@aikirun/server`.** The server now takes a config *provider* instead of a fixed options object. Two ship in the box:
  - `staticConfigProvider(overrides?)` — config fixed at startup (the default when none is supplied).
  - `dynamicConfigProvider({ refreshIntervalMs, refresh })` — reloads config on a timer so an operator can retune a running server without redeploying. The first load completes before startup finishes; if a later refresh throws, it's logged and the last-good config is kept.

  Every daemon's interval, batch limit, and imminence threshold, plus `gracefulShutdownTimeoutMs`, are now part of `ServerConfig` and individually tunable. Each polling daemon re-reads its config every cycle, so dynamic changes take effect live.

### Bug Fixes

- **Outbox entries are no longer marked published until delivery is confirmed.** Previously the publish daemon marked every entry `published` the moment `publishReadyRuns` returned, even when delivery silently failed. The run was never lost — the outbox is durable — but a falsely-`published` entry then had to wait for the republish-stale-runs daemon to sweep it up as stale (after `claimMinIdleTimeMs`, default 90s) and resend it. Publishing now returns a structured `PublishResult` (`published` / `deferred` / `failed` / `declined`); only confirmed-`published` entries are marked done, and failed, deferred, and declined runs stay pending for the next publish cycle (default ~1s) rather than waiting for the stale sweep. The republish-stale-runs daemon got the same treatment.
- **Fail-fast Redis adapters.** A shared connection tracker watches each Redis client's lifecycle, including the "socket accepted but never served" case (e.g. a stopped container's still-forwarded port) that previously wedged the client with no events. When the connection is down, `redisPublisher` returns the runs as `failed` instead of silently dropping them, and `redisTimerPriorityQueue.add` returns `{ status: "failed" }` rather than blocking. The connection supervisor also installs a no-op `error` listener so a client without one can't crash the process.
- **The built-in console logger now prints error stack traces.** `Error` values in log metadata now print with their stack trace (falling back to `name: message`) rather than the empty `{}` that `JSON.stringify` produces for an Error's non-enumerable properties. Errors are also logged under a consistent `err` metadata key across the SDK, so a pino-based logger applies its default error serializer.

### Improvements

- **Skip schema validation on the hot path.** Workflow- and task-level input/output validation no longer creates an `async` microtask when no `schema` is defined — the common (schema-less) case now runs synchronously.
- **`TimestampMs` branded type for DB timestamps.** Row timestamps are now a branded `number` (epoch ms) consistently across SDK packages, removing per-row `Date` allocations in hot read paths. No database migration is required — columns still persist as `timestamp with time zone`, and wire/JSON shapes are unchanged.
- **`withRetry` callbacks accept sync results.** `shouldRetryOnResult` and `shouldNotRetryOnError` now accept `boolean | Promise<boolean>` instead of requiring a `Promise`.
- **Docker Compose defaults.** `host.docker.internal` is mapped to `host-gateway` so the default database URL works on Linux too, and `AIKI_SERVER_AUTH_SECRET` is now unset by default so Aiki starts without IAM out of the box.

### Breaking Changes

- **`ServerRuntimeParams.options` replaced by `ServerRuntimeParams.config`.** The `ServerRuntimeOptions` interface (and its `gracefulShutdownTimeoutMs`) is removed; the timeout moved into `ServerConfig`.
  ```typescript
  // Before
  server({
    runtime: { options: { gracefulShutdownTimeoutMs: 10_000 } },
  });

  // After
  import { staticConfigProvider } from "@aikirun/server";

  server({
    runtime: { config: staticConfigProvider({ gracefulShutdownTimeoutMs: 10_000 }) },
  });
  ```
- **`jitterFactor` renamed to `factor`** on the jittered retry strategy (both the SDK type and the server contract schema).
  ```typescript
  // Before
  { type: "jittered", maxAttempts: 5, baseDelayMs: 1000, jitterFactor: 2 }

  // After
  { type: "jittered", maxAttempts: 5, baseDelayMs: 1000, factor: 2 }
  ```
- **Custom queue adapters: result types instead of `void`.** The `@aikirun/types` infra interfaces changed — `Publisher.publishReadyRuns` now returns `PublishResult`, and `TimerPriorityQueue.add` now returns `TimerAddResult` (`{ status: "added" | "failed" }`). Custom adapter implementations must return these.
- **`UnknownWorkflowVersion` type removed — use `AnyWorkflowVersion`.** The workflow registry (`add` / `addMany` / `remove` / `removeMany`) now accepts `AnyWorkflowVersion`.

### Build / Tooling

- Broad unit tests added across `@aikirun/lib` (retry, min-heap, streams, hashing, duration, stable-stringify, object/array utils) and the workflow registry/factory, with tests now running in CI.

### Documentation

- New IAM setup guide (`docs/guides/iam.md`).
- Architecture and core-concepts docs refreshed to the current design; landing page repositioned; conference deck moved out of the web root; `llms.txt` relocated under `docs/`; README overhauled.

## 0.29.2

Maintenance release — no functional or API changes. The only substantive change is the release-tooling fix below; all `@aikirun/*` packages were version-bumped together.

### Build / Tooling

- **Release publishing fails fast.** `release:publish` now aborts on the first failed `bun publish` (`|| exit 1` instead of `|| true`), so a single failing publish no longer leaves a release half-applied — some workspace packages on the registry at the new version while others stay pinned to the previous one.

## 0.29.1

### Bug Fixes

- **Restore type variance on `WorkflowVersion`, `WorkflowBuilder`, and `EventMulticaster`.** Methods declared as arrow-function properties (`name: (...) => T`) are checked with strict function variance, which broke assignability of generic workflow types. Rewrote `start`, `startAsChild`, `getHandleById`, `getHandleByReferenceId`, `send`, and `sendByReferenceId` as method signatures (`name(...): T`) so they're checked bivariantly and accept the same inputs they did before.

### Build / Tooling

- Pin `better-auth` to `1.6.11` via root `overrides` so a transitive `kysely` upgrade can't break the build on fresh installs.

## 0.29.0

### New Features

- **Embedded transport.** `client({ handler: aiki.handler })` runs client and server in the same process with no network hop. Workers and workflows are unchanged; switching transports is a config-only change.
  ```typescript
  const aiki = server({ db });
  const aikiClient = client({ handler: aiki.handler });
  ```

- **`@aikirun/memory` adapter package.** Exports `inMemoryQueue` and `inMemoryTimerPriorityQueue` — the in-memory analog of the Redis adapter, useful for embedded / single-process setups and tests.

- **`@aikirun/iam` package — pluggable identity & access management.** Extracted from `@aikirun/server`. The server's `iam` parameter is optional: omit it and the server runs with a no-op API authorizer; the dashboard probes a capabilities endpoint and renders a no-op UI.
  ```typescript
  import { iam } from "@aikirun/iam";
  server({ db, iam: iam({ db, secret, baseURL, trustedOrigins }) });
  ```

- **Optional client API key.** `client({ url })` works without an `apiKey`, paired with a server running without IAM.

- **Lazy DB provider loading.** The server defers loading the `postgres` driver until the handler or runtime actually starts. `postgres` is now a peer dependency of `@aikirun/server` and `@aikirun/iam`, so hosts that don't use Postgres no longer pull the driver into their bundle.

### Improvements

- **Discard in-flight tasks on workflow cancel.** Cancelling a run now discards its in-flight tasks rather than letting them complete.
- **Outbox cleanup on task retry and bulk cancel.** Closes missing cleanup paths.
- **Sleep queue / `state_transition` fix.** Only complete sleep queue entries of runs that actually transitioned, preventing dangling `state_transition` rows when revisions mismatch.
- **Backup subscriber bug fix.** The backup subscriber was only being created when there was *no* primary; the condition was inverted.
- **`AIKI_SERVER_AUTH_SECRET` and `AIKI_SERVER_BASE_URL` are optional** in `app/server`.
- **`@aikirun/lib` reorganization.** `@aikirun/lib/array` → `@aikirun/lib/collection/array`, `@aikirun/lib/heap` → `@aikirun/lib/collection/heap`.
- **GitHub PR workflow** for typecheck, lint, and build.

### Breaking Changes

- **`WorkflowRun` (the persisted record) renamed to `WorkflowRunRecord`.** A new `WorkflowRun` exists in `@aikirun/workflow` for the handler's `run` object (previously `WorkflowRunContext`).
  ```typescript
  // Before
  import type { WorkflowRun } from "@aikirun/types/workflow/run";

  // After
  import type { WorkflowRunRecord } from "@aikirun/types/workflow/run";
  ```

- **`WorkflowRunContext` removed.** The handler's `run` parameter is now typed as `WorkflowRun` from `@aikirun/workflow`.

- **`appContext` → `context`, and accessed via `run.context` instead of the handler's third parameter.** Bind `Context` on `workflow<Context>()` and `client<Context>()`.
  ```typescript
  // Before
  const myWorkflow = workflow({ name: "x" });
  myWorkflow.v("1", {
    async handler(run, input, appContext: AppContext) { /* ... */ },
  });
  client<AppContext>({ url, apiKey, appContext: (run) => ({ /* ... */ }) });

  // After
  const myWorkflow = workflow<Context>({ name: "x" });
  myWorkflow.v("1", {
    async handler(run, input) {
      const ctx = run.context;
    },
  });
  client<Context>({ url, apiKey, context: (run) => ({ /* ... */ }) });
  ```

- **`TimerSortedSet` → `TimerPriorityQueue`** (type, `CreateTimerSortedSet` → `CreateTimerPriorityQueue`, `redisTimerSortedSet` → `redisTimerPriorityQueue`). Server runtime param renamed accordingly:
  ```typescript
  // Before
  server({ runtime: { timerSortedSet: redisTimerSortedSet(redis, "aiki:timers") } });

  // After
  server({ runtime: { timerPriorityQueue: redisTimerPriorityQueue(redis, "aiki:timers") } });
  ```

- **`server()` shape changed.** `db` is now a `CreateDatabase` factory built via `database(...)`; auth config moved out of `handler` and into the optional `iam` parameter. `ServerHandlerParams` / `ServerHandlerAuthParams` removed.
  ```typescript
  // Before
  import { server } from "@aikirun/server";
  server({
    db: { provider: "pg", url: "..." },
    handler: { auth: { secret, baseURL, trustedOrigins } },
  });

  // After
  import { database, server } from "@aikirun/server";
  import { iam } from "@aikirun/iam";
  const db = database({ provider: "pg", url: "..." });
  server({
    db,
    iam: iam({ db, secret, baseURL, trustedOrigins }),
  });
  ```

- **`aiki migrate` requires `--package`.** Pick `server` or `iam`; each owns its own migration table (`__drizzle_migrations__server`, `__drizzle_migrations__iam`).
  ```bash
  # Before
  aiki migrate apply
  aiki migrate generate

  # After
  aiki migrate apply --package server
  aiki migrate generate --package iam
  ```

- **`@aikirun/server/config` subpath export removed.** `loadDatabaseConfig` and `DatabaseProvider` moved out of `@aikirun/server`. Use `DATABASE_PROVIDERS` / `isDatabaseProvider` from `@aikirun/types/infra/db`.

- **`@aikirun/types/api/api-key` and `@aikirun/types/api/namespace` exports removed.** These schemas are now internal to `@aikirun/iam`.

- **`app/web` renamed to `app/dashboard`.** Npm script is now `bun run dashboard`; Docker image is `aiki-dashboard`. Env var `AIKI_WEB_PORT` → `AIKI_DASHBOARD_PORT`.

## 0.28.0

### New Features

- **`@aikirun/server` is now an embeddable library.** A new `server()` factory builds an Aiki instance you can mount into your own host process. At v0.27.0 the package was only consumable as a standalone binary; you can now compose it inside your own HTTP server.
  ```typescript
  import { server } from "@aikirun/server";
  import { redisCache, redisPublisher, redisTimerSortedSet } from "@aikirun/redis";

  const aiki = server({
    db: config.database,
    cache: redisCache(redis),
    logger,
    handler: { auth: { secret, baseURL, trustedOrigins } },
    runtime: {
      publisher: redisPublisher(redis),
      timerSortedSet: redisTimerSortedSet(redis, "aiki:timers"),
    },
  });
  const runtimeHandle = await aiki.runtime.start();
  // aiki.handler is a (Request) => Promise<Response> you can mount on any server
  ```

- **New `@aikirun/cli` package, shipping the `aiki` binary.** Provides `aiki migrate apply` and `aiki migrate generate [--custom]`. The bundled Drizzle config ships inside the CLI, so when you self-host Aiki, your own application no longer needs its own Drizzle config or migration runner to apply Aiki's schema.

- **Pluggable infrastructure factories.** `Publisher`, `Cache`, and `TimerSortedSet` are now injected into the server via factory functions (`CreatePublisher`, `CreateCache`, `CreateTimerSortedSet` from `@aikirun/types/infra/*`). At v0.27.0, Redis was hard-wired into the server.

- **New `redisCache` adapter in `@aikirun/redis`.** At v0.27.0 the API-key cache used Redis inline inside the server; there was no exported cache adapter you could swap or reuse.

- **`namespaceId` is now carried on every ready run message** (`ReadyWorkflowRun.namespaceId`), so publishers/subscribers can route without an extra lookup.

### Improvements

- **The server uses Aiki's `Logger` interface throughout** instead of Pino directly. Bring your own logger by implementing the `Logger` contract — re-exported from `@aikirun/server` (and from `@aikirun/client` / `@aikirun/worker` for those surfaces).

- **Factory shapes (`CreateCache`, `CreatePublisher`, `CreateSubscriber`, `CreateTimerSortedSet`) are now synchronous.** Defer any async setup lazily inside the returned implementation.

- **`cache` is a top-level field in `ServerParams`.** Each cache instance picks its own `keyPrefix` via the `CacheContext` passed to the factory call, instead of the prefix being baked into one adapter-wide option.

- **Graceful shutdown drains daemons before closing Redis**, so in-flight daemon work doesn't trip over a closed connection.

- **`@aikirun/types` is reorganized into domain folders** (`api/*`, `infra/*`, `workflow/*`, `workflow/run`, `workflow/task`). The SDK barrels (`@aikirun/workflow`, `@aikirun/client`, `@aikirun/worker`, `@aikirun/server`) re-export the user-facing types you'll need, so most consumers should import from the SDK package directly rather than from `@aikirun/types/*`.

### Breaking Changes

- **`ClientParams.createContext` renamed to `appContext`.** This is the only purely user-facing rename in the client surface.
  ```typescript
  // Before
  client({ url, apiKey, createContext: (run) => ({ traceId: ... }) });
  // After
  client({ url, apiKey, appContext: (run) => ({ traceId: ... }) });
  ```

- **Subscriber contract reshaped.** Affects anyone implementing a custom subscriber (the bundled subscribers are already updated).
  - `Subscriber.getNextBatch` renamed to `getReadyRuns`.
  - `WorkflowRunMessage.data.workflowRunId` renamed to `data.id`.
  - `CreateSubscriber` may no longer return `Promise<Subscriber>` — it must return `Subscriber` synchronously.
  - Types moved: `@aikirun/types/subscriber` → `@aikirun/types/infra/queue`.
  ```typescript
  // Before
  import type { CreateSubscriber } from "@aikirun/types/subscriber";
  const sub: Subscriber = { getNextBatch: async (n) => [{ data: { workflowRunId } }] };
  // After
  import type { CreateSubscriber } from "@aikirun/types/infra/queue";
  const sub: Subscriber = { getReadyRuns: async (n) => [{ data: { id } }] };
  ```

- **Publisher contract reshaped.** Affects anyone implementing a custom publisher.
  - Interface `WorkflowRunPublisher` renamed to `Publisher`.
  - Payload type `WorkflowRunReadyMessage` renamed to `ReadyWorkflowRun`.
  - Module path: `server/infra/messaging/types` → `@aikirun/types/infra/queue`.
  - The `publishReadyRuns` signature still requires `NonEmptyArray<ReadyWorkflowRun>` — that part is unchanged from v0.27.0; only the type and interface names moved.

- **`@aikirun/server` config types renamed.** Only relevant if you embed the server via the new `server()` factory.
  - `ServerHandlerAuth` → `ServerHandlerAuthParams`.

- **`Logger` is no longer exported from `@aikirun/types/logger`.** Import it from the SDK barrel you're already using (`@aikirun/client`, `@aikirun/server`, or `@aikirun/worker`).
  ```typescript
  // Before
  import type { Logger } from "@aikirun/types/logger";
  // After
  import type { Logger } from "@aikirun/client";   // or @aikirun/server / @aikirun/worker
  ```

- **`logger.child()` argument renamed from `context` to `bindings`.** Behavior unchanged; only relevant if you implement the `Logger` interface yourself and were destructuring the parameter name.

- **`@aikirun/types` export paths reorganized.** If you imported subpaths directly (not via SDK barrels), update them. Notable moves:
  - `@aikirun/types/workflow-run` → `@aikirun/types/workflow/run`
  - `@aikirun/types/workflow-run-error` → `@aikirun/types/workflow/run` (errors are exported from the same barrel)
  - `@aikirun/types/task`, `@aikirun/types/task-error` → `@aikirun/types/workflow/task`
  - `@aikirun/types/subscriber` → `@aikirun/types/infra/queue`
  - `@aikirun/types/workflow-run-api` → `@aikirun/types/api/workflow-run`
  - `@aikirun/types/schedule-api` → `@aikirun/types/api/schedule`
  - `@aikirun/types/namespace-api` → `@aikirun/types/api/namespace`
  - `@aikirun/types/api-key-api` → `@aikirun/types/api/api-key`

- **Utility-type subpaths removed from `@aikirun/types`.** `array`, `duration`, `property`, `retry`, `serializable`, etc. are no longer exported subpaths. Import these from the SDK you're using — `@aikirun/workflow` re-exports `Duration`, `RetryStrategy`, `Serializable`, and so on.

- **Database migrations now run via `aiki migrate apply`** (from `@aikirun/cli`). The standalone migrate entry point at `server/infra/db/migrate.ts` is gone.

- **Redis transport package layout changed.** Package names `@aikirun/redis` and `@aikirun/http` are unchanged, but if you reference them by workspace directory, the directories moved from `sdk/transport/` to `sdk/adapter/`.

## 0.27.0

### New Features

- **Redis subscriber on per-workflow sorted sets** — `@aikirun/redis` no longer uses Redis Streams with per-workflow consumer groups. The server now publishes ready runs by `ZADD`-ing into one sorted set per workflow (per-shard when shards are in use); workers block on `BZPOPMIN` across the sorted sets they're registered for. No consumer-group bookkeeping, no polling, and a run becomes visible to a worker as soon as the publishing transaction commits.

- **Primary/backup subscriber** — When you configure a custom subscriber (e.g., `@aikirun/redis`), the worker also spawns the HTTP subscriber as a backup. If the primary's `getNextBatch` fails, the worker drains from the backup while a scheduled retry to the primary runs in the background. Automatic when you pass a non-HTTP subscriber; no code changes needed.

- **Discarded task status** — When a workflow run transitions back to `scheduled` with reason `retry`, every task from the prior attempt that is still in `running`, `awaiting_retry`, or `failed` is moved to a new terminal status, `discarded`. Discarded entries appear in the state-transition log (carrying the attempt number they belonged to) but are excluded from `TaskInfo.state`, so a run's "current tasks" only shows tasks for the live attempt.

- **Attempt counter on every state transition** — `StateTransitionBase` now carries `attempt: number`. Workflow-run and task transitions both record the workflow attempt they belong to, which the web UI uses directly to group the timeline.

- **Per-call request cancellation** — `ApiClient` methods now accept `{ signal?: AbortSignal }` as a second argument. In-flight HTTP requests can be cancelled — the worker uses this so a shutdown abort can interrupt a long-running `claimReadyV1` poll.

- **Outbox `claimed` status** — The `workflow_run_outbox` table now has a third status, `claimed`, in addition to `pending` and `published`. Combined with a `claimed_at` timestamp refreshed by worker heartbeats, this lets the server distinguish in-flight runs from abandoned ones: `republishStaleRuns` returns claims whose `claimed_at` exceeds `claimMinIdleTimeMs` to the `published` pool so another worker can pick them up. Schema migration applied automatically.

- **Server heartbeat forwarding from custom subscribers** — When the worker uses a non-HTTP subscriber, it still calls `workflowRun.heartbeatV1` on the server every 30 s per active run. Without this, the server-side outbox heartbeat is never refreshed and `republishStaleRuns` would prematurely steal the claim. Automatic, no configuration required.

- **`db:migrate:debug` script** — Alternative migrate entry-point (`bun db:migrate:debug`) that runs each migration file in its own transaction. Works around `drizzle-kit migrate` wrapping all pending migrations in a single transaction, which Postgres rejects when one migration adds an enum value (`ALTER TYPE … ADD VALUE`) that a later migration references. Same journal format as `drizzle-kit migrate`, so the two paths are interchangeable.

### Breaking Changes

- **`WorkflowRunBatch` renamed to `WorkflowRunMessage`** in `@aikirun/types/subscriber`. Update custom subscriber implementations:
  ```typescript
  // Before
  import type { WorkflowRunBatch } from "@aikirun/types/subscriber";

  // After
  import type { WorkflowRunMessage } from "@aikirun/types/subscriber";
  ```

- **`SubscriberDelayParams` simplified** — Removed `polled`, `at_capacity`, and `heartbeat` variants; only `no_work` and `retry` remain. Capacity backpressure is now handled inside the worker (via a binary latch on free slots) rather than by asking the subscriber for an at-capacity delay. Update custom subscribers:
  ```typescript
  // Before
  case "polled": return delayParams.foundWork ? 0 : intervalMs;
  case "at_capacity": return atCapacityIntervalMs;
  case "heartbeat": return intervalMs;

  // After
  case "no_work": return intervalMs;
  ```

- **`Subscriber.getNextBatch` signature** — Now accepts `(size, options?: { abortSignal?: AbortSignal })`. Implementations should honour the signal so a worker shutdown can promptly interrupt a blocking call (e.g., `BZPOPMIN`).

- **`SubscriberContext.workflows` is now `NonEmptyArray<WorkflowMeta>`** — The worker refuses to start with zero registered workflows, so subscribers can rely on at least one entry.

- **`WorkflowRunClaimReadyRequestV1` shape changed** — Removed `workerId` (was unused) and removed per-workflow `shard`; added top-level optional `shards?: string[]`. Shards are a worker-level filter applied to all of its workflows, not a per-workflow attribute, so the old shape forced custom clients to build the Cartesian product themselves. Affects callers of the contract directly.

- **`@aikirun/lib/address` module removed** — `getWorkerConsumerGroupName` and `getWorkflowStreamName` are no longer needed since the Redis subscriber dropped streams + consumer groups. Remove imports if you used them.

- **`splitArray` renamed to `partitionArray`** in `@aikirun/lib/array` with a richer signature that lets each branch carry a different element type:
  ```typescript
  // Before
  const [matches, rest] = splitArray(items, (item) => predicate(item));

  // After
  const { whenTrue, whenFalse } = partitionArray(items, (item) =>
    predicate(item) ? { meetsCondition: true, item } : { meetsCondition: false, item }
  );
  ```

- **`distributeRoundRobin` removed** from `@aikirun/lib/array` — Round-robin distribution across workflow sorted sets is now done inside a Redis Lua script (`ROUND_ROBIN_ZPOPMIN_SCRIPT`), so the JS helper is dead code.

### Improvements

- **Sub-second timer dispatch via Redis** — Each timer type (sleep elapsed, retry, task retry, scheduled, event/child wait timeout, recurring) has a daemon that scans the DB on a 1 s tick for entries due within `imminenceThresholdMs` (default 3 s). Entries already due are queued and published immediately; the rest go into a single Redis sorted set keyed by `dueAt`-encoded rank. A separate consumer daemon blocks on a signal list paired with the sorted set: when a new entry is added, its `dueAt` is `LPUSH`-ed onto the list, the consumer's `BRPOP` returns, and it pops everything due. Long-tail timers still live in Postgres and only enter the sorted set when they become imminent.

- **Daemons replace `setInterval` crons** — The server's background workers (renamed from `crons/` to `daemons/` internally) now run as a loop with a dynamically computed delay: the next tick fires `intervalMs - durationMs` after the current one finishes, so a slow tick can't overlap with the next one. Replaces the previous `setInterval`-based scheduling that could fire concurrent invocations of the same job under load.

- **Worker shutdown** — `stop()` is now idempotent. It closes subscribers before awaiting the subscriber loop, so blocking calls (e.g., `BZPOPMIN`) unblock by way of the connection closing rather than by polling for the abort signal — the worker no longer hangs at shutdown.

- **Redis keys namespaced under `aiki:`** — All Aiki Redis keys (workflow sorted sets, timer sorted set, signal list) are prefixed so they can't collide with user keys in shared Redis instances.

- **Timer dispatch skips intermediate `scheduled` state** — Due workflow runs now transition directly from `sleeping`/`awaiting_*` to `queued` and are added to the outbox in one step, removing one round-trip of state transition for every timer-driven dispatch.

- **`claimReadyV1` query plan** — The previous query joined the outbox against a derived table built from large `OR` + `CASE WHEN` branches, which the planner's cost grew non-linearly with the number of registered workflows. Replaced with regular joins so plan time scales linearly.

- **`assertRetryAllowed` precheck removed from SDK** — The server is the sole authority on whether a retry is permitted. The SDK no longer rechecks the retry strategy before starting execution; the server's state-machine refusal is what enforces it.

### Web UI

- **Timeline attempt grouping** — Attempt groups are now derived from the `attempt` field on each transition rather than inferred from `scheduled` reason flags. Task transitions are attributed to the workflow attempt that was open when they happened.
- **Discarded task rendering** — Discarded tasks have their own colour and glyph in tables and timelines.
- **Reason shown for `queued` state** — Previously only the `scheduled` status displayed its `reason`; `queued` now does too, since runs can land in `queued` directly when their timer was already due.

## 0.26.0

### Breaking Changes

- **`@aikirun/subscriber-redis` renamed to `@aikirun/redis`** — Shorter package name. Update your install and imports:
  ```typescript
  // Before
  import { redisSubscriber } from "@aikirun/subscriber-redis";

  // After
  import { redisSubscriber } from "@aikirun/redis";
  ```

- **`@aikirun/subscriber-db` renamed to `@aikirun/http`** — Renamed to reflect what it actually does: poll the server's HTTP API. This is an internal package bundled with `@aikirun/worker` — no user code changes needed unless you imported it directly.

- **Transport packages moved** — Internal directory restructure from `sdk/subscriber/` to `sdk/transport/`. No impact on published packages.

## 0.25.0

### Breaking Changes

- **`@aikirun/task` merged into `@aikirun/workflow`** — The `@aikirun/task` package has been removed. Import `task` from `@aikirun/workflow` instead:
  ```typescript
  // Before
  import { task } from "@aikirun/task";
  import { workflow } from "@aikirun/workflow";

  // After
  import { task, workflow } from "@aikirun/workflow";
  ```

  Update your install command:
  ```bash
  # Before
  npm install @aikirun/workflow @aikirun/task @aikirun/client @aikirun/worker

  # After
  npm install @aikirun/workflow @aikirun/client @aikirun/worker
  ```

- **`@aikirun/worker` no longer depends on `@aikirun/client`** — The client is injected at runtime, not a compile-time dependency. No code changes needed — you already pass the client instance when spawning a worker.

## 0.24.1, 0.24.2 & 0.24.3

### Patch Changes

- @aikirun/lib and @aikirun/subscriber-db should not be listed as a depdencies on npm. They are private packages.

## 0.24.0

### New Features

- **`@aikirun/endpoint` package** — Push-based workflow execution for serverless environments. Exposes a Web Standard `(Request) => Promise<Response>` handler that receives workflow runs via signed HTTP requests from the Aiki server. Works with Cloudflare Workers, AWS Lambda, Vercel, and any platform supporting the Fetch API.
  ```typescript
  import { endpoint } from "@aikirun/endpoint";

  const handler = endpoint({
    workflows: [myWorkflowV1],
    client: aikiClient,
    secret: process.env.AIKI_ENDPOINT_SECRET,
  });
  ```

- **Pluggable subscribers** — Work discovery is now a pluggable concern. The client no longer bundles subscriber logic or manages Redis connections. Two subscriber packages are available:
  - `@aikirun/subscriber-db` — DB polling (default, used automatically when no subscriber is specified)
  - `@aikirun/subscriber-redis` — Redis Streams for lower-latency delivery

  Custom subscribers can be implemented via the `CreateSubscriber` type from `@aikirun/types/subscriber`.

### Improvements

- **Worker fallback delay fix** — When the worker falls back from a failed primary subscriber to the DB subscriber, it now uses the fallback subscriber's delay config instead of the primary's.
- **`@aikirun/lib` enforces sub-path imports** — Import from specific sub-paths (e.g., `@aikirun/lib/duration`) instead of the package root.
- **`@aikirun/task` no longer depends on `@aikirun/workflow`** — Reduced coupling between packages.
- **Type restructuring** — `Logger`, error classes (`TaskFailedError`, `NonDeterminismError`, `WorkflowRunRevisionConflictError`, etc.), and `ReplayManifest` moved to dedicated files in `@aikirun/types` for cleaner imports.

### Breaking Changes

- **`client()` no longer accepts `redis` config** — Redis is now configured at the subscriber level, not the client. The client is a lightweight HTTP-only connection.
  ```typescript
  // Before
  const c = client({ url: "...", apiKey: "...", redis: { host: "localhost", port: 6379 } });

  // After
  const c = client({ url: "...", apiKey: "..." });
  ```

- **`client.close()` removed** — The client no longer manages long-lived connections. Remove any `await client.close()` calls.

- **`apiKey` is now required** — No longer falls back to `process.env.AIKI_API_KEY`.

- **`worker.name` removed** — Workers no longer require a `name` param. Worker identity is auto-generated via ULID.
  ```typescript
  // Before
  const w = worker({ name: "order-worker", workflows: [...] });

  // After
  const w = worker({ workflows: [...] });
  ```

- **`subscriber` param on `worker()` changed** — No longer accepts `{ type: "redis" }` or `{ type: "db" }` strategy objects. Pass a `CreateSubscriber` factory function instead.
  ```typescript
  // Before
  const w = worker({ workflows: [...], subscriber: { type: "redis" } });

  // After
  import { redisSubscriber } from "@aikirun/subscriber-redis";
  const w = worker({ workflows: [...], subscriber: redisSubscriber({ host: "localhost", port: 6379 }) });
  ```

- **`opts` renamed to `options`** across all SDK packages — Applies to `worker()`, `workflow.v()`, `task()`, and `schedule()`.
  ```typescript
  // Before
  worker({ workflows: [...], opts: { maxConcurrentWorkflowRuns: 10 } });
  task({ name: "x", handler: fn, opts: { retry: { type: "fixed", maxAttempts: 3 } } });

  // After
  worker({ workflows: [...], options: { maxConcurrentWorkflowRuns: 10 } });
  task({ name: "x", handler: fn, options: { retry: { type: "fixed", maxAttempts: 3 } } });
  ```

- **`trigger` moved from `WorkflowDefinitionOptions` to `WorkflowStartOptions`** — Trigger is a runtime/caller concern, not a definition concern.

- **Re-exports removed from `@aikirun/client`** — Types like `Logger`, `RedisConfig`, `SubscriberStrategy`, `WorkflowRunBatch`, and `ConsoleLogger` are no longer exported from the client package. Import from their new locations:
  - `Logger` → `@aikirun/types/logger`
  - `Subscriber`, `CreateSubscriber` → `@aikirun/types/subscriber`
  - Error classes → `@aikirun/types/workflow-run-error`, `@aikirun/types/task-error`

### Documentation

- Architecture docs reframed around pluggable subscriber abstraction instead of centering on Redis Streams
- Diagrams updated to show both pull (workers) and push (endpoints) delivery models

## 0.23.1

### Improvements

When waiting on run to hit some terminal state, the state transition id is used as a cursor for cutting of history. This cursor should be advanced on every poll so that is cuts of progressively larger chunks of history

## 0.23.0

### New Features

- **Organization invite link flow** — Admins can invite users via email and share a copyable invite link. New `AcceptInvitation` page handles the full flow: unauthenticated users are redirected to sign-in/sign-up with the invite URL preserved, then returned to accept after authentication.
- **Namespace RBAC** — Namespace member operations are now guarded by namespace-level roles instead of requiring org admin:
  - **Admin**: full member management (add, remove, change roles)
  - **Member**: read-only view of the member list
  - **Viewer**: no access to the member panel
  - Org owners/admins retain implicit namespace admin access
- **Namespace soft delete** — Namespaces are soft-deleted instead of hard-deleted. Active sessions are cleared and associated API keys are revoked on deletion.
- **Namespace membership management** — New APIs for managing namespace members: `setMembershipV1`, `removeMembershipV1`, `listMembersV1`, and `listForUserV1`.

### Web UI

- **Organization settings page** — New settings page with tabbed layout (Members / Namespaces) for managing org members, pending invitations, namespace members, and namespace lifecycle.
- **Invite link UX** — Pending invitations show a "Copy Link" button for easy sharing. Invitation acceptance page displays org name, inviter email, and role.
- **Role-aware settings** — API Keys tab is hidden for non-namespace-admins.

### Improvements

- **Organization role in auth context** — `OrganizationSessionRequestContext` now carries `organizationRole`, resolved during authorization rather than at each handler.

## 0.22.0

### New Features

- **`hasTerminatedV1` API endpoint** — New server endpoint that efficiently checks whether a workflow run has reached a terminal state after a given state transition, without fetching the full run object.
- **Organization management UI** — New settings page for managing organizations.

### Improvements

- **`waitForStatus` optimization** — The SDK `handle.waitForStatus()` now uses the new `hasTerminatedV1` endpoint to detect terminal states via state transition history rather than polling the full run state. This fixes a bug where the handle could miss fast state transitions.
- **Cross-origin auth support** — Better Auth now sets `SameSite=none; Secure` cookies and the auth client sends credentials, enabling multi-domain deployments.

## 0.21.0

### Improvements

- **Unit-of-work pattern for database layer** — Restructured the DB layer to use a `Repositories` interface with a built-in `transaction()` method. Services now receive a single `repos` object instead of individual repository instances, and transactional code operates on `txRepos` (scoped repositories) instead of passing raw `tx` parameters through every call.
- **Multi-provider database groundwork** — Moved all Postgres-specific code under `server/infra/db/pg/` (repositories, schema, migrations, provider) and introduced provider-agnostic type interfaces in `server/infra/db/types/`. The `createDatabase()` factory now returns `{ conn, repos, betterAuthSchema }` instead of a raw connection. MySQL and SQLite providers are stubbed but not yet implemented.
- **Auth service decoupled from Postgres** — `createAuthService` now accepts a generic `conn`, `provider`, and `betterAuthSchema` instead of a Postgres-specific `DatabaseConn`, enabling future auth support on other database providers.
- **Extracted `WorkflowRunOutboxStatus` type** — Moved the outbox status type to a shared constants file for reuse.

## 0.20.0

### New Features

- **Workflow name prefix search** — The workflow list API now accepts a `namePrefix` filter for searching workflows by name prefix
- **Filter runs by schedule ID** — Workflow run list API now supports a `scheduleId` filter for finding runs created by a specific schedule
- **Task counts per run** — Workflow run list responses now include per-run `taskCounts` broken down by status (`completed`, `running`, `failed`, `awaiting_retry`)

### Web UI

- **Complete rewrite of the web console** — The dashboard has been rebuilt with a new sidebar navigation layout, dedicated runs list page with filtering and workflow search, dedicated schedules list page, refactored run detail page with separate data/execution/timeline tabs, redesigned API keys page, and dark/light theme support

## 0.19.0

### New Features

- **DB-based work distribution** — New `db` subscriber strategy that uses the database outbox table for work distribution, eliminating the need for Redis as a message broker. Workers poll the server's new `claimReadyV1` and `heartbeatV1` API endpoints to claim and heartbeat workflow runs directly.
- **Redis is now optional** — The server can run without a Redis dependency. When `REDIS_HOST` is not set, the server starts without Redis — API key caching gracefully degrades to DB-only lookups, and the Redis publish/republish crons are skipped.
- **Automatic fallback to DB subscriber** — When using the `redis` subscriber strategy, the worker automatically falls back to the `db` strategy after 2 consecutive Redis failures, improving resilience to Redis outages.
- **Stale run republishing** — New server cron that detects published outbox entries that haven't been claimed within `claimMinIdleTimeMs` and republishes them to Redis streams, preventing runs from getting stuck.

### Breaking Changes

- **Default subscriber strategy changed from `redis` to `db`** — Workers now default to the `db` strategy. To keep using Redis streams:
  ```typescript
  // Before (implicit redis default)
  worker.start();

  // After (explicit redis)
  worker.start({ subscriber: { type: "redis" } });
  ```

## 0.18.0

### New Features

- **Cancellation cascade** — When a workflow run is cancelled, cancellation now automatically cascades to all non-terminal child and grandchild runs. This is implemented as a bundled system workflow (`aiki:cancel-child-runs`) that the SDK registers automatically.
- **Replay manifest & non-determinism detection** — The SDK now tracks a `ReplayManifest` that detects when workflow code diverges from its recorded execution history. A new `NonDeterminismError` is thrown with details about unconsumed manifest entries (task IDs, child workflow run IDs) when replay divergence is detected.
- **Event multicasting by reference ID** — New `sendByReferenceId` method on event multicasters and `multicastEventByReferenceV1` API endpoint allow sending events to workflow runs identified by their reference ID instead of run IDs.
- **Bulk cancel API** — New `cancelByIdsV1` endpoint for cancelling multiple workflow runs by their IDs in a single call.
- **List child runs API** — New `listChildRunsV1` endpoint to list child workflow runs of a parent, with optional status filtering.
- **Workflow source discrimination** — Workflows are now classified as `"user"` or `"system"` source, allowing system workflows (like cancellation cascade) to be separated from user-defined workflows.
- **Unified state transitions** — Workflow run and task state transitions are now stored in a single table discriminated by `type: "workflow_run" | "task"`, replacing the previous separate transition types.

### Web UI

- Dashboard and workflow detail pages now filter by `source: "user"` to hide system workflows.
- Schedule list responses now return `{ schedule, runCount }` items instead of embedding `runCount` in the schedule object.
- Run detail page updated for new queue-based data structures (`taskQueues`, `sleepQueues`, `childWorkflowRunQueues`).

### Improvements

- **CAM queue architecture** — `WorkflowRun` data model restructured from dictionary-based lookups to queue-based structures: `tasks` → `taskQueues`, `sleepsQueue` → `sleepQueues`, `childWorkflowRuns` → `childWorkflowRunQueues`. This supports the Content-Addressed Model where queues are consumed in forward-only fashion.
- **Lightweight state transition responses** — `transitionStateV1` now returns only `{ revision, state, attempts }` instead of the full `WorkflowRun`.
- **`createV1` returns only ID** — `WorkflowRunCreateResponseV1` now returns `{ id }` instead of the full `WorkflowRun` object.
- **Server migrated from in-memory store to Postgres** — The entire server persistence layer has been migrated from in-memory maps to Postgres, including new repositories for sleep queues, event wait queues, child workflow run wait queues, state transitions, and a workflow run outbox.
- **Server crons decomposed** — The monolithic cron module has been split into focused modules: `publish-ready-runs`, `queue-scheduled-runs`, `schedule-retryable-runs`, `schedule-retryable-task-runs`, `schedule-sleep-elapsed-runs`, `schedule-event-wait-timed-out-runs`, `schedule-child-workflow-run-wait-timed-out-runs`, `schedule-recurring-workflows`.
- **ULIDs for all IDs** — All entity IDs (workflow runs, workers, etc.) now use ULIDs instead of UUIDs.
- **Worker graceful shutdown** — `worker.stop()` now awaits the poll loop's abort completion before shutting down, preventing dangling promises.
- **Concurrent task execution** — Task state transitions no longer increment the parent workflow run's revision, enabling `Promise.all([taskA.start(), taskB.start()])` without revision conflicts.
- **Validation before revision check** — State transitions now validate the transition itself before checking revision conflicts, providing better error messages.
- **Child workflow wait queues partitioned by status** — Wait results are now keyed by terminal status (`cancelled`, `completed`, `failed`), fixing a bug where waiting on a different status during replay would return the wrong wait result.
- **API key validation fix** — API key validation no longer incorrectly splits on underscores within the secret portion.

### Bug Fixes

- Fixed `StatusWaitResults` not being partitioned by status, causing incorrect wait results on replay when the awaited status changed.

### Breaking Changes

- **`WorkflowRun` shape restructured** — Queue-based data model:
  ```typescript
  // Before
  run.tasks["address"]             // TaskInfo
  run.sleepsQueue["name"]          // SleepQueue
  run.childWorkflowRuns["address"] // ChildWorkflowRunInfo
  run.address                      // string
  run.options                      // WorkflowStartOptions (always present)

  // After
  run.taskQueues["address"]              // TaskQueue { tasks: TaskInfo[] }
  run.sleepQueues["name"]                // SleepQueue
  run.childWorkflowRunQueues["address"]  // ChildWorkflowRunQueue { childWorkflowRuns: ChildWorkflowRunInfo[] }
  // run.address removed
  run.options                            // WorkflowStartOptions | undefined
  ```

- **`expectedRevision` renamed to `expectedWorkflowRunRevision`** on all task state transition requests.
- **`createV1` response changed** from `{ run: WorkflowRun }` to `{ id: string }`.
- **`transitionStateV1` response changed** from `{ run: WorkflowRun }` to `{ revision, state, attempts }`.
- **`transitionTaskStateV1` response changed** from `{ run, taskId }` to `{ taskInfo: TaskInfo }`.
- **`setTaskStateV1`, `sendEventV1` now return `void`** instead of `{ run: WorkflowRun }`.
- **`TaskStartOptions.reference` removed** — Task reference IDs are no longer supported:
  ```typescript
  // Before
  await myTask.start(run, input, { reference: { id: "my-ref" } });

  // After
  await myTask.start(run, input);  // identity is content-addressed
  ```
- **`WorkflowRunTransition` replaced by `StateTransition`** — Transition types changed:
  ```typescript
  // Before
  import type { WorkflowRunTransition } from "@aikirun/types/workflow-run";
  transition.type === "state"       // WorkflowRunStateTransition
  transition.type === "task_state"  // WorkflowRunTaskStateTransition

  // After
  import type { StateTransition } from "@aikirun/types/state-transition";
  transition.type === "workflow_run"  // WorkflowRunStateTransition
  transition.type === "task"          // TaskStateTransition
  ```
- **`ChildWorkflowRunInfo.statusWaitResults` → `childWorkflowRunWaitQueues`** — Now a record keyed by terminal status.
- **Workflow list/filter APIs require `source` field**:
  ```typescript
  // Before
  client.workflow.listV1({});

  // After
  client.workflow.listV1({ source: "user" });
  ```
- **`WorkflowFilter` restructured** — Now a discriminated union requiring `source`:
  ```typescript
  // Before
  { name: "my-workflow", versionId: "1.0.0", referenceId: "ref" }

  // After
  { name: "my-workflow", source: "user", versionId: "1.0.0", referenceId: "ref" }
  ```
- **Sort `field` removed from list endpoints** — `sort.field` property removed from `listV1` and `listTransitionsV1`; only `sort.order` remains.
- **Schedule list response changed** — From `{ schedules: Schedule[] }` to `{ schedules: { schedule: Schedule; runCount: number }[] }`. `runCount` removed from the `Schedule` type itself.
- **Schedule `pauseV1` and `resumeV1` now return `void`** instead of the schedule object.

## 0.17.0

### New Features

- **Authentication and Authorization** - Full authentication system with better-auth integration
  - Sign in/sign up flows with email/password
  - Session-based authentication for the web dashboard
  - API key authentication for SDK clients
  - Organization and namespace multi-tenancy support

- **API Key Management** - Create, list, and revoke API keys from the web dashboard
  - API keys are scoped to namespaces
  - Keys are hashed for secure storage

- **Organization and Namespace Support** - Multi-tenant architecture
  - Create and switch between organizations
  - Create namespaces within organizations
  - Onboarding flow for new users to create organization and namespace

- **Database Persistence Layer** - PostgreSQL schema for Aiki core entities
  - Workflow, workflow run, task, schedule persistence
  - Sleep queue and event wait queue tables
  - State transition tracking tables
  - Drizzle ORM with migrations

### Web UI

- Added sign in and sign up pages
- Added organization and namespace selectors in header
- Added user menu with sign out
- Added settings page with API key management
- Added onboarding flow for new users
- Protected routes require authentication

### Improvements

- SDK client now requires API key authentication (via `apiKey` param or `AIKI_API_KEY` env variable)
- SDK client URL path changed to include `/api` prefix
- Added database migration commands to root package.json (`db:generate`, `db:migrate`, `db:push`)

### Breaking Changes

- **SDK client requires API key** - Update your client initialization:
  ```typescript
  // Before
  const aikiClient = client({
    url: "http://localhost:9850",
    redis: { host: "localhost", port: 6379 },
  });

  // After
  const aikiClient = client({
    url: "http://localhost:9850",
    apiKey: "your-api-key", // or set AIKI_API_KEY env variable
    redis: { host: "localhost", port: 6379 },
  });
  ```

- **`OverlapPolicy` renamed to `ScheduleOverlapPolicy`** - Update your imports:
  ```typescript
  // Before
  import type { OverlapPolicy } from "@aikirun/types/schedule";

  // After
  import type { ScheduleOverlapPolicy } from "@aikirun/types/schedule";
  ```

- **`eventsQueue` renamed to `eventWaitQueues`** in `WorkflowRun` type
- **`EventState` renamed to `EventWaitState`** - Types for event waiting have been renamed for clarity
- **`EventQueue` renamed to `EventWaitQueue`**
- **`WorkflowFailureCause` renamed to `WorkflowRunFailureCause`**
- **Workflow run list filter `runId` renamed to `id`**

## 0.16.0

### Breaking Changes

- **Schedule `name` property removed** - Schedules no longer have a `name` property. Use `reference.id` for explicit identity instead
- **`ScheduleHandle.name` removed** - The handle returned from `activate()` no longer has a `name` property
- **`getByNameV1` replaced with `getByReferenceIdV1`** - Update API calls accordingly
- **`WorkflowRunConflictError` renamed to `WorkflowRunRevisionConflictError`**

### New Features

- **Schedule reference IDs with conflict policies** - Assign explicit reference IDs to schedules with configurable conflict behavior (`"upsert"` or `"error"`)
- **Workflow run conflict detection** - When starting workflows with reference IDs, conflicts are now detected by comparing input hashes. Same reference + same input returns existing run; same reference + different input + `"error"` policy throws an error
- **`inputHash` added to `WorkflowRun`** - Workflow runs now include an `inputHash` field for conflict detection

### Web UI

- Schedule table improvements (ID/Reference ID columns, filters, removed Name column)
- Fixed "Clear All" for schedule status filter

## 0.15.0

### New Features

- **Scheduled Workflows** - Run workflows on a schedule using cron expressions or intervals. Define schedules with `schedule()` and activate them with `schedule.activate()`.

### Web UI

- Added Schedules tab to the dashboard for viewing and managing scheduled workflows
- Added status filtering for schedules (active/paused/deleted)
- Filters now persist in the URL, allowing browser back/forward navigation to restore filter state

### Improvements

- Separated workflow, task, and worker definition options from runtime options for better clarity
  - `TaskOptions` → `TaskDefinitionOptions` + `TaskStartOptions`
  - `WorkflowOptions` → `WorkflowDefinitionOptions` + `WorkflowStartOptions`

### Breaking Changes

- **`TaskPath` renamed to `TaskAddress`** - Update type imports if used directly
- **`WorkflowRunPath` renamed to `WorkflowRunAddress`** - Update type imports if used directly
- **`onConflict` renamed to `conflictPolicy`** - Update your code:
  ```typescript
  // Before
  task.with().opt("reference.onConflict", "return_existing").start(run, input);

  // After
  task.with().opt("reference.conflictPolicy", "return_existing").start(run, input);
  ```

## 0.14.0

### Bug Fixes

- Fixed infinite task retry bug where tasks would retry indefinitely
- Fixed `waitForStatus` incorrectly treating non-expected terminal statuses as expected

### Web UI

- Added Run ID and Reference ID filters for workflow runs
- Added copy buttons for IDs throughout the UI
- Made status and version filters multi-select dropdowns
- Added filter debounce for smoother UX
- Added date dividers to timeline when date changes between transitions
- Added attempt dividers to timeline (combined with date when both change)
- Show task name and truncated ID in error section when workflow fails due to task
- Added distinct orange styling for task `awaiting_retry` status in timeline
- Removed redundant "Task:" prefix from timeline entries
- Fixed scroll-to-top issue when filtering
- Added error state handling for failed filter requests
- Made live indicator pulse more visible
- Removed Dashboard heading and Refresh button (use browser refresh)

### API Improvements

- Added `runId` filter to workflow run list API
- Added `referenceId` filter to workflow run list API
- Workflow run list now returns `referenceId` in response

## 0.13.0

### Breaking Changes

- Client creation is lazy under the hood, no need to may the factory function async

## 0.12.0

### Web UI
- New React-based web UI for monitoring workflows
- View workflow runs, statuses, and details
- Docker support with nginx for production deployment

### Workflow API
- `workflow.listV1` - List all workflows with run counts
- `workflow.listVersionsV1` - List versions for a workflow
- `workflow.getStatsV1` - Get run statistics by status

### Docker
- Moved server Dockerfile to `server/Dockerfile`
- Added `web/Dockerfile` for the web dashboard
- Docker Compose now starts both server and web services

### Breaking Changes
- Renamed environment variables:
  - `AIKI_PORT` → `AIKI_SERVER_PORT`
  - `AIKI_HOST` → `AIKI_SERVER_HOST`
- Default server port changed to `9850`
- Default web port is `9851`

### Other
- Added `name` and `versionId` to child workflow run info
- Added Aiki logo assets

## 0.11.2

### Fixes

- On client stop, disconnect from redis immediately, no need to wait for pending responses

## 0.11.1

### Fixes

- Fixed bug in set value by path function

## 0.11.0

### Breaking Changes

- **Renamed `getHandle` to `getHandleById`** on workflow versions for clarity and consistency with the new reference ID method

### New Features

- **Added `getHandleByReferenceId` method** to workflow versions, allowing retrieval of workflow run handles using a reference ID instead of the run ID

### Fixes

- Fixed retry strategy schema validation

## 0.10.1

### Patch Changes

Workflow, Task and Event schemas now work with any validation library that implements [Standard Schema](https://standardschema.dev/) (Zod, Valibot, ArkType, etc.).

## 0.10.0

### Schema Validation Migration

Migrated schema validation from Zod to ArkType across both server and client SDK. ArkType handles nested discriminated unions better than Zod, which was causing issues with complex workflow state types.

### Redis Streams Reliability Fix

Fixed a critical bug where concurrent blocking `XREADGROUP` requests caused messages to get stuck in the Pending Entries List (PEL). The worker now sends blocking requests sequentially instead of concurrently, preventing message loss during workflow execution.

Also changed default `claimMinIdleTimeMs` from 180 seconds to 90 seconds for faster recovery of stuck messages.

### Void Type Support

Added support for `void` types across the SDK:
- Workflow input and output can now be `void`
- Task input and output can now be `void`
- Event data can now be `void`

This allows for cleaner type definitions when workflows, tasks, or events don't require data.

### Console Logger Improvements

- Added configurable log level
- Pretty logs are now enabled by default

### Breaking Changes

- Removed `startAt` trigger strategy to avoid potential clock skew issues between client and server. Use `delayed` trigger strategy instead.
- Timestamps are now validated to be positive numbers

### API Improvements

- User-exposed methods no longer require branded types, making the API easier to use

## 0.9.0

### Breaking Changes

- Renamed `contextFactory` to `createContext` in client configuration
- Renamed subscriber type `redis_streams` to `redis`

### New Features

- Schema validation for cached results: when a schema is provided, cached task/child workflow outputs are validated against the schema on replay. If the cached shape doesn't match, the workflow fails immediately.

## 0.8.0

### Breaking Changes

- Renamed `idempotencyKey` to `reference.id` for workflows, tasks and events
- Renamed `workflowId` to `name` on WorkflowVersion and WorkflowRun
- Renamed `taskId` to `taskName`
- Renamed `sleepId` to `sleepName`
- Renamed `eventId` to `eventName`
- Renamed `workerId` to `workerName`. Actual worker ID is now auto-generated UUID
- Renamed `shardKey` to `shard`
- Changed workflow handler signature: order is now `(run, input, context)` instead of `(input, run, context)`
- Separated sleep name and duration into separate args
- Workflow run paths are now internal (only workflow run IDs exposed to users)
- Task paths are now internal (task IDs generated on first run)
- Workflow run IDs now use UUIDs
- `tasksState` renamed to `tasks` (now stores TaskInfo with id, name, state, inputHash)
- `sleepsState` renamed to `sleepsQueue`
- `childWorkflowRunPath` renamed to `childWorkflowRunId`

### New Features

- Smart sleep duration handling during replay: if code is refactored to increase sleep duration, the workflow sleeps only the remaining delta; if duration is decreased, it returns immediately
- Added optional input/output schema validation for tasks and workflows (validation errors fail the workflow)
- Builder pattern for event options (`.with().opt()`)
- When event data is void, `data` param not required for `send` method
- Workers can have `reference.id` for external correlation
- `onConflict` policy for reference ID conflicts on workflows and tasks (`"error"` | `"return_existing"`)
- Added `awake_early` scheduled reason to differentiate between duration expiry and manual awakes
- Tasks and child workflows now track `inputHash`
- Added ID to state transitions
- Added `WorkflowRunConflictError` class for conflict handling

### Bug Fixes & Improvements

- When workers hit conflicts during workflow execution, they now leave the message for another worker to retry
- Sleep/wait for event/childWorkflow conflict errors are now converted to suspended errors.
- State transition conflict errors skip retry
- Fixed bug where worker name was passed to message queue instead of ID

### Internal

- Moved shared schema to separate file to prevent circular import
- Added logging improvements (task name in logs, various debug logs)
- Created `getTaskPath`, `getWorkflowRunPath` helper functions
- Created branded types for `WorkerName` and `WorkerId`
- Added `hashInput` helper function
- Renamed "error" module to "serializable"
- Ensured task outputs and event data are serializable
- Removed `TaskStateNone` and `SleepStateNone`
- Changed default server port

## 0.7.0

### Child Workflow Runs

Workflows can now spawn and manage child workflows using `workflow.startAsChild()`.

- `waitForStatus()` waits for child to reach a terminal status
- Optional timeout support with `{ timeout: { minutes: 5 } }`
- Race condition prevention: atomic check when transitioning to `awaiting_child_workflow`

### Event Multicasters

Added event multicasters for broadcasting events to multiple workflow runs.

### Handle Improvements

- `waitForStatus()` renamed from `waitForState()` for clarity
- `awake()` method added to wake sleeping workflows
- Event data type defaults to `undefined` when not specified

### Workflow Output Validation

Workflow input and output are now verified at compile time to be serializable.

### Handler Return Type Inference

Handler return type can now be auto-inferred from the handler body - no need to annotate.

### Bug Fixes

- Fixed race condition where events arriving between workflow start and event wait were missed
- Fixed incorrect condition negation when waiting for child workflow status
- Fixed `WorkflowRunFailedError` not precluding further retries
- Disallowed state transitions from awaiting states to paused (resuming from paused would skip the awaited operation)

## 0.6.0

### Minor Changes

- Add workflow events for external signal handling
  * Define type-safe events on workflow versions with optional schema validation
  * Wait for events inside workflows with optional timeout
  * Send events via typed handles (from start() or getHandle())
  * Queue-based model with idempotency key support for deduplication
- New `awaiting_retry` state for tasks when retry delay exceeds spin threshold
- Workers now send time deltas instead of absolute timestamps to resolve clock skew
- Fix assertRetryAllowed to transition workflow to failed state before throwing
- Fix clock skew in task retry: suspend on Redis redelivery, let server schedule

## 0.5.3

### Patch Changes

- Merge per-package changelogs into one changelog

## 0.5.2

### Patch Changes

- Add missing entrypoint for sleep types

## 0.5.1

### Patch Changes

- Add missing entry point in types package

## 0.5.0

### Minor Changes

- Depend only on latest aiki packages

## 0.4.0

### Minor Changes

- Do not depend on older versions of aiki packages

## 0.3.3

### Patch Changes

- No need to mark @aikirun/lib as a dev dependency since it is bundled at build time

## 0.3.2

### Patch Changes

- Mark @aikirun/lib as a dev dependency

## 0.3.1

### Patch Changes

- Use `bun publish` instead of `changeset publish`

## 0.3.0

### New Features

- Add durable sleep to workflow runs
- Add workflow run cancellation
- Implement workflow pause and resume
- Define state machine for workflow and task state transitions

### Breaking Changes

- Rename `worker.start()` to `worker.spawn()`
- Rename `runCtx` to `run`
- Rename `exec` to `handler`
- Rename `WorkflowSleepingError` to `WorkflowSuspendedError`
- Prefix API request/response types with their namespace

### Improvements

- Unify `state-handle` and `run-handle` for interacting with running workflows
- State transitions now return updated state, reducing round trips
- Add reason field to queued state, to distinguish workflows waking up vs being retried
- Only new workflow runs and retries increment the attempt counter
- Remove Redis from docker-compose (users bring their own infrastructure)

## 0.2.0

### Breaking Changes

**API Renames**

- `task.name` → `task.id`
- `workflow.name` → `workflow.id`
- `workflowVersionId` spelled out verbosely

**Options API**

- Removed `withOpts()` method from tasks, workflows, and workers
- Use inline `opts` for static configuration:
  ```typescript
  task({ id: "send-email", exec, opts: { retry: { maxAttempts: 3 } } });
  ```
- Use `with().opt().start()` for runtime variations:
  ```typescript
  task.with().opt("idempotencyKey", "key").start(run, input);
  ```

**Worker API**

- `workflows` moved to worker params (required at definition time)
- `id` is now mandatory
- Client passed to `start()` instead of `worker()`:
  ```typescript
  const w = worker({ id: "w1", workflows: [v1] });
  await w.start(client);
  ```
- Workers subscribe to specific workflow versions (streams scoped to `workflow/{id}/{version}`)

**Package Structure**

- `@aikirun/lib` is now internal (not published)
- Public types moved to `@aikirun/types`

## 0.1.13

### Patch Changes

- Update documentation and build tooling
  - Migrate from Deno/JSR to Bun/npm
  - Update installation instructions to use npm
  - Fix TypeScript build configuration

## 0.1.10

### Patch Changes

- Remove @aikirun/task dependency on @aikirun/client

## 0.1.0 - 2025-11-09

### Added

Initial release of all Aiki packages:

**@aikirun/types** - Core type definitions for:
- Workflow and task execution
- Workflow run states and transitions
- Trigger strategies (immediate, delayed)
- Retry configuration
- Event handling
- Client interfaces

**@aikirun/lib** - Foundation utilities including:
- Duration API with human-readable time syntax (days, hours, minutes, seconds)
- Retry strategies (never, fixed, exponential, jittered)
- Async helpers (delay, fireAndForget)
- Process signal handling for graceful shutdown
- JSON serialization utilities
- Array and object utilities
- Polling with adaptive backoff

**@aikirun/workflow** - Workflow SDK with:
- Workflow definition and versioning
- Multiple workflow versions running simultaneously
- Task execution coordination
- Structured logging
- Type-safe workflow execution

**@aikirun/task** - Task SDK for:
- Task definition
- Automatic retry with multiple strategies
- Idempotency keys for deduplication
- Structured error handling
- Task execution within workflows

**@aikirun/client** - Client SDK for:
- Connecting to Aiki server
- Starting workflow executions
- Polling workflow state changes
- Type-safe input/output handling
- Custom logger support

**@aikirun/worker** - Worker SDK for:
- Executing workflows and tasks
- Horizontal scaling across multiple workers
- Durable state management and recovery
- Redis Streams for message distribution
- Graceful shutdown handling
- Polling with adaptive backoff
