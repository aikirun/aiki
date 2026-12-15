# Database and Migrations

- Running server/examples end-to-end needs a database: SQLite (the default in the example `.env` files; nothing to install) or Postgres.
- Unit tests (`bun run test:unit`) are hermetic and do not require a database.
- Integration tests (`bun run test:integration`) require a database. Credentials should be in `.env.test` at the repo root (see [`.env.test.example`](https://github.com/aikirun/aiki/blob/main/.env.test.example)).
- Schema sources, one per service and database — a schema change goes into both databases' schemas:
    - `sdk/server/src/infra/db/sqlite/schema.ts` and `sdk/server/src/infra/db/pg/schema.ts`
    - `sdk/iam/src/infra/db/sqlite/schema.ts` and `sdk/iam/src/infra/db/pg/schema.ts`
- Repository get-by-key methods return `T | null`, never `T | undefined` — coalesce drizzle's row access (`rows[0] ?? null`).

Generate migrations:

```bash
bun run db:migrate:generate
# or for a single service
bun run --cwd sdk/server db:migrate:generate
```

Custom migration (hand-written SQL/data backfill):

```bash
bun run --cwd sdk/server db:migrate:generate:custom
```

Apply migrations locally (server app):

```bash
bun run --cwd app/server db:migrate:apply
```

When schema changes, commit generated migration SQL and `meta/` snapshot files together with schema edits.

## Gotchas

- **Never hand-author or hand-edit `meta/` snapshot files.** Snapshots must come from the generator; a doctored snapshot misdescribes the schema and silently corrupts every future diff. Editing the *generated SQL* is fine (e.g., inserting a data backfill between statements) until the migration is merged.
- **Never edit a migration's SQL once it is merged.** A database records each applied migration by tag with the hash of its SQL, and `migrate apply` refuses to run while an applied migration's SQL differs from what was recorded. A fix goes in a new migration. Where a merged migration's SQL was changed all the same, `previous-hashes.json` beside the migrations lists the hash of its earlier SQL by tag, and `migrate apply` accepts a database that recorded one of them.
- **A SQLite table rebuild must not name the temporary table in front of a column.** drizzle-kit rebuilds a table as `__new_<table>` and renames it, and writes the table's constraints against the temporary name: `CHECK("__new_workflow"."source" IN (…))`. Delete the `"__new_workflow".` from the generated SQL before merging. The SQLite that ships with macOS, which Bun uses there, does not rewrite that name when it renames the table, so the migration fails. `migration.test.ts` beside each SQLite schema fails while one is left.
- **Backfill before you drop.** When a migration replaces a column, order the statements: add new columns → backfill from the old column → drop the old column. Once the drop runs, the data is gone. If a new `CHECK` constraint depends on backfilled values, the backfill must cover every row the constraint binds, or the `ADD CONSTRAINT` fails on live data.
- **`timestampMs` columns are `timestamp with time zone` in Postgres**, mapped to epoch milliseconds by a custom type whose `toDriver` serializes ISO strings. Drizzle operators (`lte`, `eq`, …) apply the mapping automatically, but raw `` sql`...` `` fragments do NOT — binding an epoch number (or casting `::bigint`) into a timestamptz column fails at runtime and typechecks fine. In raw fragments, bind `new Date(ms).toISOString()` with `::timestamptz`. Similarly, `` sql<Date>`${column}` `` strips the decoder — chain `.mapWith(column)`.
- **Lock a run before its outbox row and its sleeps.** When two transactions lock the same two rows in opposite orders, each can end up waiting for the other, and Postgres aborts one of them with `deadlock detected`:

    ```
    A: locks the run                    B: locks the run's outbox row
    A: wants the outbox row → waits     B: wants the run → waits
    ```

    So a transaction that writes a run and its outbox row or sleeps writes the run first. This holds when the decision depends on the outbox row too: lock the run, then read the outbox row and decide.
- **A locking statement that waits re-checks only the row it locked.** When a `select … for update` or an `update` waits for another transaction, Postgres does not run it again once that transaction commits. It checks the newest version of the locked row against the statement's conditions. Rows from other tables keep the version the statement saw before the wait, and rows the other transaction inserted are not seen at all:

    ```
    A: points a run at a new state transition, and holds the run
    B: selects the run joined to its latest state transition, for update  → waits for A
    A: commits
    B: checks the run's new version against the old state transition     → returns no row
    ```

    So keep the conditions of a locking statement on the locked row's own columns, such as its status or revision. When you also need other rows, lock the row in one statement and read the rest in a second one: the second statement starts after the wait, so it sees what was committed. The same goes for `exists` or a subquery on another table inside a locking statement. SQLite runs one write transaction at a time, so only Postgres behaves this way.
- Apply migrations only when explicitly asked; the operator runs them (see AGENTS working rules).
