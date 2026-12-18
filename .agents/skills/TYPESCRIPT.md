# TypeScript

This document outlines the TypeScript coding style and conventions for the project. It is intended to ensure consistency, readability, and maintainability across the codebase.

## 1. TypeScript style

- Prioritize clean, readable, and maintainable TypeScript code.
- Employ modern language features and patterns where appropriate and consistent with the existing codebase.
- Prefer `unknown` to `any`; never introduce `any` (explicit or implicit).
- Skip explicit type annotations on `let`/`const` when TypeScript infers the type from the initializer. Annotate where inference can't carry the intent (public signatures, empty collections).
- Use string-literal unions backed by `as const` arrays for known strings (`WORKFLOW_RUN_STATUSES` style); no TypeScript `enum`s.
- API responses: do NOT use `0 | 1`; convert to `true | false`.
- Type assertions are a last resort, with two accepted uses: branded ids and timestamps (`as WorkflowRunId`, `as TimestampMs`) and `as const`. Non-empty arrays are never asserted with `as NonEmptyArray<T>` and never assembled by hand from a destructured first element. When non-emptiness is already proven (a length-preserving `.map` over a `NonEmptyArray`, or a value just past an `isNonEmptyArray` guard), wrap it in `asNonEmptyArray(...)` from `@aikirun/lib/collection/array`; when it is not proven, use the `isNonEmptyArray` guard. Never assert to silence a genuine type error, and never use non-null assertions (`!`) without a proven invariant right above (see the testing guide for the one accepted pattern).
- No single-line `if` statements — always braces on their own lines.
- Use `Array.from(new Set(...))` rather than spreading a Set; avoid spread for concatenating potentially large arrays — use `concat` or push loops.
- Exhaustiveness checks use `satisfies` in the `default`/`else` branch: `value satisfies never` (or `value satisfies "a" | "b"` for the not-yet-handled remainder).
- Prefer `async`/`await` with `try`/`catch` over `.catch()` chaining.
- A branch like `result instanceof Promise ? await result : result` is deliberate (it avoids microtask overhead for sync values) — don't collapse it into a bare `await`.
- Log errors under the `err` key (pino's default error serializer).
- Use template literals instead of string concatenation.
- Avoid re-typing arrow function parameters when inference is sufficient: `items.map(item => item.id)` NOT `items.map((item: ItemType) => item.id)`.
- Do not rename default imports with `as`.
- Use `import Bar = Foo.Bar` namespace aliases with caution — if `Foo.Bar` is renamed, the alias won't auto-update.
- Error handling: prefer guard clauses and explicit error types; avoid complex/nested ternaries. Simple ternaries for assignments are acceptable if readable. Guard clauses first, happy path last.
- A file either holds code or re-exports other files (a barrel), never both. When an `index.ts` that holds code needs to re-export a new file, first move its code into a named file of its own.
- Model state that changes over time as a discriminated union held in one `let state`, and act on it in a `switch (state.type)` that ends in `default: state satisfies never` (`createBinaryLatch` in `lib/src/async/latch.ts`). Each variant carries only the fields that exist in that state. Do not keep several variables and work out the state by comparing them.
- Walk a value the code does not control with a loop and a set of visited objects, not with recursion: a circular or very deep value overflows the stack (`describeErrorCauses` in `lib/src/error/cause.ts`, `set` in `lib/src/object/overrider.ts`). Recursion is fine only when a structure the code owns bounds its depth, as the defaults do in `mergeValues` (`lib/src/object/merge.ts`). Recursion is also fine when the value goes through `JSON.stringify` anyway: `JSON.stringify` overflows on a very deep value too, so a loop gains almost nothing. Keep a set of the value's ancestors, so that a value that contains itself throws a clear error instead of overflowing (`stableStringify` in `lib/src/json/stable-stringify.ts`).
- Leave an optional property out when it has no value; do not write it as `undefined`. `new Error(message, { cause: undefined })` gives the error a `cause` property, and it prints as `[cause]: undefined`. Build the object first, then add the key under an `if`.

## 2. Naming Conventions

- Suffix variable names with units (`timeoutDurationSeconds`; this codebase's convention is `Ms` for epoch/duration milliseconds).
- Use `UpperCamelCase` for class names and types, `lowerCamelCase` for variables and functions, and `SCREAMING_SNAKE_CASE` for constants.
- Classes: noun phrases. Methods/functions: verb phrases.
- No abbreviated variable names (`wf`, `ctx`, `cfg`) — write `workflow`, `context`, `config`.
- Timestamps are epoch milliseconds (`TimestampMs`) everywhere in code; never `Date` objects in domain types.
- Name public surfaces (parameters, error classes, error messages) from the caller's side, never from how the implementation stores or shapes the value. The test: if the implementation changed that detail, would the caller's code change? If not, the detail stays out of the name. A codec's `decode` takes `encoded` (what `encode` returned), not `body` (the key it is stored under); the error is `InvalidEncodedValueError`, not `InvalidEnvelopeError`. Names the user chose themselves (a codec's `name`) are caller-side and fine.
- An error class names a thing and what was found about it: `ClientCodecMissingError` (the client codec is missing), `WorkflowRunSuspendedError` (the workflow run is suspended), `WorkflowRunNotExecutableError` (the workflow run is not executable). Do not name an action and a verdict on it. `ClientCodecSkipForbiddenError` says skipping is forbidden, when it is only refused for a child whose parent applied the codec; `ChildWorkflowRunClientCodecSkippedError` says what was found: the child workflow run's client codec is skipped.
- A factory's required argument object is `XParams`; an optional tuning bag beside it is `XOptions` (`redisSubscriber(params: RedisConnectionParams, options?: RedisSubscriberOptions)`).
- A local's name is its role and its noun (`pooledChildRun`, `referencedSchedule`), never the role alone (`pooled`, `first`, `own`) and never how the value was produced (`…Seed`). The reader meets the name far from the line that assigned it.
- Name a function for what it returns on every input, not for one outcome or one caller's use. A function that validates is `validate`, not `describeRejection`, even when its caller only acts on a rejection.

## 3. Interfaces and Types

- Co-locate interfaces near their use.
- Minimize optional-only interfaces; use discriminated unions where shapes diverge.
- Avoid dynamic field mapping (iterating over a mapping object to transfer properties). Prefer explicit property assignment for type safety.
- Use type predicate functions (`value is MyType`) for narrowing types in conditionals.
- Use discriminated unions with exhaustiveness checks (`satisfies` in the default branch) when modelling objects that can be one of several distinct shapes.
- The runtime validation schemas in `sdk/server/src/contract/schema/` (arktype) duplicate the unions from `types/` as string literals. The contract procedures are compile-time bound to the API types, but the check is one-directional: a schema accepting shapes outside the API type fails `bun run check`, while a schema missing a newly added union member infers a subtype and still compiles — it only fails at runtime parsing. When adding a union member (a new status, reason, or variant) in `types/`, update the matching schema in the same change.
- A contract input that the server hashes or stores as it arrived rejects undeclared keys with `.onDeepUndeclaredKey("reject")`. That covers the whole `activateV1` request in `contract/procedure/schedule.ts`, which the server hashes into the schedule's definition, and only the `options` field of `workflowRun.createV1` and of a task create, which are written to the row as sent. arktype ignores a key the schema doesn't declare and keeps it in the parsed value. Without the rejection, an extra key gets stored or changes a hash, and a deeply nested one overflows the stack in `stableStringify`. An input the server reads field by field doesn't need the rejection: an extra key there goes nowhere, and refusing it only breaks a client that sends one.
- A callback reports its verdict in its return value (`{ valid: true } | { valid: false; reason: string }`), and the caller decides what a failure does. A contract of "throws on failure" cannot be written in a type: a callback that returns `false` satisfies `=> void` and is silently treated as success.
- Keep a mechanism apart from the rule it enforces. The mechanism takes the rule as a parameter and is named for what it does: a config provider that keeps the last valid config takes a `validate` function, and "no setting is NaN" is one validation passed to it.
- A value stored for a later step to find (a schedule's next run, a hash, a cursor) is produced by the same procedure that step uses to find it. Two calls into a library can disagree on edge cases: the server once stored a cron schedule's next run with `next()` and looked for it with `prev()`, and on the days the clocks change, `prev()` never found it. When the two sides disagree, change the writer, not the reader.

## 4. Development flow

- Run `bun run check` (typecheck) and `bun run lint` before finishing; use `bun run lint:fix` to auto-fix. Make sure there are no Biome complaints before pushing.
- `biome-ignore` suppressions are a last resort and must carry a justification after the colon stating the invariant that makes the suppressed rule safe (e.g., a length assertion directly above a non-null assertion). If you can't state the invariant, fix the underlying issue instead.
- Read failing check/lint output before assuming it's pre-existing — it is usually your own new violation.
- Compile changed TypeScript and run the appropriate targeted tests.

## 5. Comments

No AI-style explanatory comments. Don't document the framework default. Don't paraphrase the code. Don't summarise code or tests in a comment so later readers can skip reading them — a summary that restates behaviour is a second source of truth that silently drifts. A comment is justified only when behaviour is non-obvious and a name/structure change couldn't carry it. When in doubt, delete it.

Comments describe the current design in present tense — the constraint the code can't show. Never chronicle bugs fixed, reference prior approaches ("no longer", "instead of the old X"), or contrast with alternatives that were never shipped.

Write for the package's audience. A comment's vocabulary must not exceed what a reader of that package can see: `types/` is read by SDK consumers, so its doc comments describe the contract as visible from the package boundary (workers, claims, refreshes), never internals of another package (server daemons, outbox rows, database statuses). Put mechanism detail in a comment in the package that implements the mechanism.

## 6. Security

- Input Sanitization: Assume all external inputs (user-provided, API requests) are untrusted. Sanitize/validate thoroughly.
- Always parametrize SQL queries to prevent SQL injection. Never interpolate user input directly into queries.
- Principle of Least Privilege: Enforce role-based access control and ensure processes/users have only the minimum necessary permissions.
- Error Handling: Return generic errors to clients; avoid leaking stack traces or internal details.
- Dependency Evaluation: Vet libraries before importing; avoid assuming any dependency is appropriate for every business scenario or context.
