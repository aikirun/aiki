# @aikirun/hasher

Toolkit for switching between input hashers in Aiki.

Aiki stores a hash of each workflow and task input, and uses it to recognise an input it has seen before. By default this is a plain SHA-256 hash, which anyone can compute. You can give the client your own hasher instead, for example one that uses a secret key.

You can write a hasher without this package: the client takes any function that matches the `CreateHasher` type from `@aikirun/types`. This package helps when you change hashers on a running app. The new hasher gives the same input a different hash, and `switchHashers()` lets Aiki recognise both.

## Installation

```bash
npm install @aikirun/hasher
```

## Quick Start

### `switchHashers()`

Combines the hasher you're moving to with the one you're leaving, so Aiki still recognises inputs hashed by either:

```typescript
import { client } from "@aikirun/client";
import { switchHashers } from "@aikirun/hasher";

const aiki = client({
	url: "http://localhost:9876",
	hasher: switchHashers({ current: paymentsHasher, deprecated: [billingHasher] }),
});
```

Don't make this change in one go on a running app. [Replacing a Hasher](#replacing-a-hasher) has the steps.

Each hasher in the switch needs a name. The one from `encryption()` in [`@aikirun/codec`](https://www.npmjs.com/package/@aikirun/codec) already has one. To name your own, build it with `hasher()`.

### `hasher()`

Builds a hasher with a name, which tells `switchHashers()` who made a hash:

```typescript
import { hasher } from "@aikirun/hasher";

const paymentsHasher = hasher({
	name: "payments",
	hash: async (input) => ({ value: await hmac(key, input) }),
	for: async () => (input) => hmac(key, input),
});
```

- `name` identifies your hasher, and is stored with every hash. Keep it once chosen: with a different name, the same input no longer matches the hash Aiki stored for it. Adding a name later has the same effect, so if you might replace your hasher one day, give it a name from the start.
- `hash()` makes the hash of an input. Equal inputs must get the same hash, so if you turn the input into JSON, sort its object keys first.
- `for()` takes a hash that `hash()` made earlier, and returns a function that hashes inputs the same way. Aiki calls it when a worker picks up a run, so everything in that run is hashed the same way, even if your key changes before the run finishes. With a single key it always returns the same function. If your key can change, put a key ID in the hash and look the key up here. Return `null` when you no longer have that key.

Use the same hasher in every client: the ones that start workflows, and the ones your workers use.

## Replacing a Hasher

Say you start a workflow with the reference ID `order-123`, then start it again with the same input, for example because a request was retried. Aiki compares the two input hashes, sees the same input, and returns the existing run.

If you replace the hasher in between, the same input gets a different hash. Aiki takes it for a different input and, by default, the second `start()` throws an error.

`switchHashers()` prevents this. New hashes come from `current`, and hashes made by the other hashers still match.

To replace `billingHasher` with `paymentsHasher`:

1. Announce `paymentsHasher` in every process that has a client: your app servers and your workers. They now recognise its hashes, but don't store any yet.

   ```typescript
   hasher: switchHashers({ current: billingHasher, next: paymentsHasher })
   ```

2. Once every process has the announcement, switch:

   ```typescript
   hasher: switchHashers({ current: paymentsHasher, deprecated: [billingHasher] })
   ```

3. Once you no longer need `billingHasher`, use `paymentsHasher` alone:

   ```typescript
   hasher: paymentsHasher
   ```

Before you drop `billingHasher` in step 3, check that:

- Every run started with it has finished. Those runs can't continue without it.
- Your app won't call `start()` again with a reference ID from before the switch.
- Each schedule without a reference ID has been activated at least once since the switch. Otherwise the next activation creates a second schedule.

### If you have no hasher yet

Use `"default"` in place of `billingHasher`. It stands for the plain SHA-256 hash Aiki makes when no hasher is configured:

```typescript
switchHashers({ current: "default", next: paymentsHasher })
switchHashers({ current: paymentsHasher, deprecated: ["default"] })
```

You can skip the first check above. Runs that use the plain hash finish without `"default"`, because Aiki can always make that hash itself.

If `paymentsHasher` uses a secret key, don't stop at step 2. While `"default"` is listed, your app still sends the plain hash of every workflow input to the server, and that's the guessable hash you're moving away from.

## License

Apache-2.0
