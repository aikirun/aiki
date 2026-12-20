<p align="center">
  <img src="app/website/public/assets/aiki-logo-combo.svg" alt="Aiki" height="80">
</p>

<h3 align="center">Durable execution engine</h3>

<p align="center">
  <img src="https://img.shields.io/badge/status-beta-yellowgreen" alt="Status">
  <a href="https://www.npmjs.com/org/aikirun"><img src="https://img.shields.io/npm/v/@aikirun/workflow?label=npm" alt="npm version"></a>
  <a href="https://aiki.run/docs"><img src="https://img.shields.io/badge/docs-aiki.run-764ba2" alt="Docs"></a>
  <a href="https://discord.aiki.run"><img src="https://img.shields.io/badge/discord-join-5865F2?logo=discord&logoColor=white" alt="Discord"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-blue" alt="License"></a>
</p>

<hr />

Durable execution is a fault-tolerant paradigm for building applications, especially long-running workflows. Some workflows take minutes, others take days, months or years. They wait on humans, survive crashes, retry on failure, and coordinate across systems. Building these with traditional code means wiring together message queues, crons, state machines, and fragile recovery logic.

With Aiki, workflows are plain TypeScript. Aiki makes them durable: each workflow is a virtual thread of execution that can be suspended intentionally or due to crashes/intermittent failures, and automatically resumed from where it left off.

Aiki's architecture is a server that orchestrates, and workers that execute — all shipped as libraries. Run both inside your app, or run the server standalone. Where each component runs is configuration, not architecture; workflow code never changes.

## Example: Subscription Trial

A workflow that activates a 14-day free trial and waits for the user to pay. If payment arrives early, it completes immediately. If the trial expires, the user is downgraded.

```typescript
import { event, task, workflow } from "@aikirun/workflow";

const activateTrial = task({
  name: "activate-trial",
  async handler(userId: string) { /* your code */ },
});

const downgradeToFree = task({
  name: "downgrade-to-free",
  async handler(userId: string) { /* your code */ },
});

export const trialV1 = workflow({ name: "subscription-trial" }).v("1.0.0", {
  events: {
    payment: event(),
  },
  async handler(run, input: { userId: string }) {
    await activateTrial.start(run, input.userId);

    // Wait until payment is received or the 14-day trial expires
    const result = await run.events.payment.receive({ timeout: { days: 14 } });
    if (result.timeout) {
      await downgradeToFree.start(run, input.userId);
    }
  },
});
```

Behind this code, the workflow is persisted at every step: it survives crashes and waits out the 14 days without holding any system resources.

## Try it

The Aiki server is a library: `server({ db })` returns a fetch API HTTP handler `(Request) => Promise<Response>` and a background runtime. Mount the handler in any HTTP server — in the same process as your app, or in a process dedicated to Aiki. The example below runs everything in one process.

Install the SDK packages:

```bash
npm install @aikirun/workflow @aikirun/client @aikirun/worker @aikirun/server @aikirun/memory
```

SQLite needs no driver: Aiki uses the SQLite built into Node.js and Bun. To use Postgres instead, also install `postgres`. `@aikirun/server` declares it as an optional peer dependency, so your package manager does not install it on its own.

Apply Aiki's schema migration to your database:

```bash
# SQLite: creates the file if it doesn't exist
DATABASE_PROVIDER=sqlite DATABASE_PATH=./aiki.db \
  npx aiki-server migrate apply

# Postgres
DATABASE_PROVIDER=pg DATABASE_URL=postgresql://user:password@your-db-host:5432/aiki \
  npx aiki-server migrate apply
```

Save the trial workflow above to `workflow.ts` (exported as `trialV1`), then bootstrap and run it:

```typescript
// app.ts
import { client } from "@aikirun/client";
import { inMemoryTimerPriorityQueue } from "@aikirun/memory";
import { database, server } from "@aikirun/server";
import { worker } from "@aikirun/worker";
import { trialV1 } from "./workflow";

// Server and worker, both running in this process
const aikiServer = server({
  db: database({ provider: "sqlite", path: "./aiki.db" }),
  timerPriorityQueue: inMemoryTimerPriorityQueue(),
});
const runtimeHandle = aikiServer.runtime.start();

const aikiClient = client({ handler: aikiServer.handler });
const workerHandle = worker({ workflows: [trialV1] }).start(aikiClient);

// Start the workflow
const handle = await trialV1.start(aikiClient, { userId: "user-123" });

// Simulate the payment arriving
await handle.events.payment.send();
const result = await handle.wait();
console.log("Run status:", result.state.status);

await workerHandle.stop();
await runtimeHandle.stop();
```

Using Postgres? Pass its connection string instead: `database({ provider: "pg", url: "postgresql://user:password@your-db-host:5432/aiki" })`.

Run it:

```bash
npx tsx app.ts   # or: bun run app.ts
```

The trial activates, the payment event ends the 14-day wait early, and the run completes.

Above, the client invokes `aikiServer.handler` directly — no network hop. If the server runs in a different process, point the client at it with `client({ url: "https://..." })`. Workflow code is unchanged.

To see a run survive a crash, and to watch it in the dashboard, follow the [Quick Start](https://aiki.run/docs/getting-started/quick-start).

### Standalone server + dashboard

Prefer to run the server in its own process with a web dashboard? The `aiki` binary runs both. It is one downloaded file with its own runtime, so there is no Node, Bun or Docker to install. Download it for your machine.

macOS (Apple Silicon):

```bash
curl -fsSL https://github.com/aikirun/aiki/releases/latest/download/aiki-darwin-arm64 -o aiki
```

Linux (x64):

```bash
curl -fsSL https://github.com/aikirun/aiki/releases/latest/download/aiki-linux-x64 -o aiki
```

Linux (ARM):

```bash
curl -fsSL https://github.com/aikirun/aiki/releases/latest/download/aiki-linux-arm64 -o aiki
```

Then:

```bash
chmod +x aiki
export DATABASE_PROVIDER=sqlite DATABASE_PATH=./aiki.db
./aiki migrate apply
./aiki server start      # Server: http://localhost:9850

# In another terminal:
./aiki dashboard start   # Dashboard: http://localhost:9851
```

There is no binary for Windows or Intel Macs yet; use Docker Compose there. You can also run the server and dashboard from source with Bun. See [Standalone server](https://aiki.run/docs/installation/standalone-server) for all three, plus its settings.

<br>
<p align="center">
  <img src="app/website/public/assets/aiki-dashboard-demo.gif" alt="Aiki Dashboard Demo" width="800">
</p>

## Features

| Feature | Description |
|---------|-------------|
| **Durable Execution** | Workflows survive crashes and resume from the last checkpoint |
| **Workflow Versioning** | Ship new workflow versions without breaking in-flight runs |
| **Pull or Push** | Long-lived workers pull work today — push to serverless endpoints is coming soon |
| **Flexible Topology** | One process or many — split the server, workers, and endpoints apart with a config change, not a rewrite |
| **Child Workflows** | Modular, reusable sub-workflows that run in parallel on other workers |
| **Typed Events** | Wait for external signals with full TypeScript support; waiting releases the worker until the event arrives |
| **Event Timeouts** | Set deadlines for human responses |
| **Durable Sleep** | Sleep for days, months, or years without blocking workers |
| **Scheduled & Recurring Runs** | Cron and interval-based workflow schedules |
| **Retries** | Failed tasks retry on the policy you configure |
| **Idempotency** | Attach your own IDs to correlate runs with your data; duplicate submits return the existing run |
| **Horizontal Scaling** | Add workers; Aiki distributes work automatically |

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              Your Application                               │
│                    (Uses Aiki SDK to start workflows)                       │
└─────────────────────────────────────┬───────────────────────────────────────┘
                                      │
                                      ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                              Aiki Server                                    │
│             Orchestrates runs, persists state in your database              │
│         Embedded in your process, or hosted as a standalone service         │
└─────────────────────┬─────────────────────────────────┬─────────────────────┘
                      │                                 │
                      │ Pull (Subscribers)              │ Push (HTTP) — coming soon
                      ▼                                 ▼
        ┌──────────────────────────┐       ┌──────────────────────────┐
        │  Workers                 │       │  Endpoints               │
        │  Long-lived processes    │       │  Serverless functions    │
        │  in your infrastructure  │       │  on any platform         │
        └──────────────────────────┘       └──────────────────────────┘
```

You choose where each component runs: everything in one process, or a central server with distributed workers. Workflow code stays the same.

## Documentation

- **[Getting Started](https://aiki.run/docs/getting-started/quick-start)** — Install, set up, and build your first workflow
- **[Core Concepts](https://aiki.run/docs/core-concepts/workflows)** — Workflows, tasks, events, schedules, workers, and the client
- **[Installation](https://aiki.run/docs/installation)** — Set Aiki up in your project, with the server embedded or standalone
- **[Guides](https://aiki.run/docs/guides/determinism)** — Determinism, retries, refactoring, reference IDs, and reliable hooks
- **[Architecture](https://aiki.run/docs/architecture/overview)** — How orchestration, state, and work discovery fit together
- **[Examples](./examples/src/workflows)** — Runnable workflows
- **[llms.txt](https://aiki.run/llms.txt)** — Docs index for AI agents and LLMs

## Requirements

- **Runtime**: Node.js 22.16+ or Bun 1.4+
- **Modules**: ESM only (`import`/`export`); CommonJS is not supported
- **Database**: SQLite or PostgreSQL 14+ (MySQL coming soon)

See [Installation](https://aiki.run/docs/installation) to set Aiki up in your project.

## Packages

**Core** — what most projects install:

- [`@aikirun/workflow`](https://www.npmjs.com/package/@aikirun/workflow) — Define workflows and tasks
- [`@aikirun/client`](https://www.npmjs.com/package/@aikirun/client) — Typed connection to the Aiki server (embedded or hosted); workflows, workers, and schedules attach to it
- [`@aikirun/worker`](https://www.npmjs.com/package/@aikirun/worker) — Long-lived worker for pull-based execution
- [`@aikirun/server`](https://www.npmjs.com/package/@aikirun/server) — Embeddable server library

**Optional** — add when you need it:

- [`@aikirun/endpoint`](https://www.npmjs.com/package/@aikirun/endpoint) — Push-based execution on serverless platforms (coming soon)
- [`@aikirun/iam`](https://www.npmjs.com/package/@aikirun/iam) — Multi-tenancy, API keys, and dashboard auth
- [`@aikirun/memory`](https://www.npmjs.com/package/@aikirun/memory) — Sub-second timer dispatch and work delivery inside a single process
- [`@aikirun/redis`](https://www.npmjs.com/package/@aikirun/redis) — Sub-second timer dispatch and cross-host work distribution
- [`@aikirun/codec`](https://www.npmjs.com/package/@aikirun/codec) — Toolkit for payload transformation
- [`@aikirun/encryption`](https://www.npmjs.com/package/@aikirun/encryption) — Payload encryption with key rotation
- [`@aikirun/hasher`](https://www.npmjs.com/package/@aikirun/hasher) — Toolkit for switching between input hashers

## Stability

Aiki is in beta. The SDK is stable, and breaking changes will get a deprecation path.

Upgrade `@aikirun/*` packages together — they share a version, and a mixed set will not compile.

## Community

- [Discord](https://discord.aiki.run) — questions, feedback, and discussion
- [GitHub Issues](https://github.com/aikirun/aiki/issues) — bugs and feature requests

## License

Apache 2.0 — see [LICENSE](LICENSE)
