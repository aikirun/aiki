---
title: Hashers
description: Change how Aiki hashes your inputs, for example by using your own secret key.
---

Aiki stores a hash of every workflow and task input, and compares hashes to tell whether two inputs are the same. That's how a [replayed](./determinism.md) run finds the results of tasks it has already finished, and how Aiki knows that a schedule you [activate](../core-concepts/schedules.md#idempotent-activation) already exists. It's also how Aiki notices that you reuse a [reference ID](./reference-ids.md) with a different input, in which case `start()` throws by default.

By default this is a SHA-256 hash of the input, which anyone can compute. Say a workflow takes an email address as its input. Someone who can read the server's database can hash `alice@example.com` in the same way, look for the result, and find out that Alice is in your data. This works even if a codec encrypts your payloads. A hasher that uses a secret key prevents it.

If you use [`encryption()`](./codecs.md#encrypt-payloads), you already have such a hasher.

## Write a Hasher

A hasher is a function that returns a `hash()` and a `for()`. The types are in `@aikirun/types/infra/hasher`:

```typescript
type CreateHasher = (context: { logger: Logger }) => Hasher;

interface Hasher {
	hash(input: unknown): Hash | Promise<Hash>;
	for(hash: string): BoundHasher | null | Promise<BoundHasher | null>;
}

interface Hash {
	value: string;
	deprecatedValues?: string[];
	nextValues?: string[];
}

type BoundHasher = (input: unknown) => string | Promise<string>;
```

This hasher uses a secret key:

```typescript
import { createHmac } from "node:crypto";
import { client } from "@aikirun/client";
import type { CreateHasher } from "@aikirun/types/infra/hasher";

// You provide hashingKey and stableStringify()
const hmac = (input: unknown) =>
	createHmac("sha256", hashingKey)
		.update(stableStringify({ input }))
		.digest("base64url");

const hashWithPrefix = (input: unknown) => `payments:${hmac(input)}`;

const paymentsHasher: CreateHasher = () => ({
	hash: (input) => ({ value: hashWithPrefix(input) }),
	for: (hash) =>
		hash.startsWith("payments:") ? hashWithPrefix : null,
});

const aikiClient = client({
	url: "http://localhost:9850",
	hasher: paymentsHasher,
});
```

`hash()` makes the hash that Aiki stores, as `value`. Equal inputs have to get the same hash, even if their properties are in a different order, so `stableStringify()` has to sort them.

`for()` is there because a run can still be in progress when you change your hasher. To find the tasks that the run has already finished, a worker has to hash their inputs the way they were hashed before. So it passes the stored hash of the run's input to `for()`, and uses the function it gets back for everything in that run.

Return `null` from `for()` if another hasher made the hash, which is what the `payments:` prefix is for. The worker then leaves the run to be picked up again later, as it does [when a codec is missing](./codecs.md#when-a-codec-is-missing-or-fails).

The optional fields of `Hash` are for [changing hashers on a running app](#change-hashers-on-a-running-app). You can leave them out until then.

Give every client the same hasher: the ones in your workers and endpoints, and the ones that start workflows or activate schedules.

### Build It with hasher()

In most cases, use `hasher()` from `@aikirun/hasher` instead of writing the whole hasher yourself:

```package-install
@aikirun/hasher
```

```typescript
import { hasher } from "@aikirun/hasher";

const paymentsHasher = hasher({
	name: "payments",
	hash: hmac,
});
```

It puts the name in front of each hash, like the prefix above, and takes care of `for()`. You need that name when you change to another hasher one day, because it tells the hashes of the two apart. Don't change the name later, because it is part of every hash.

## Change Hashers on a Running App

A new hasher gives the same input a different hash, so to Aiki it looks like a different input. If you changed hashers in a single deploy, that would cause two problems:

- Say you've started a workflow with the reference ID `order-123`. Starting it again with the same ID and the same input would throw, as if you had changed the input.
- Activating a schedule again would create a second schedule. If the schedule has a reference ID, it would throw instead, for the same reason as above.

`switchHashers()` from `@aikirun/hasher` prevents both. Aiki stores the hashes of the `current` hasher, and still recognizes the hashes of the others.

### Add a Hasher

If your app has no hasher yet, switch from `"default"`, which stands for the hash that Aiki makes by itself:
1. Deploy the new hasher as `next` to every process that has a client, including your workers. They still store the default hash, but already recognize the new one:

   ```typescript
   hasher: switchHashers({
   	current: "default",
   	next: paymentsHasher,
   })
   ```

2. When every process runs that version, make the new hasher `current`:

   ```typescript
   hasher: switchHashers({
   	current: paymentsHasher,
   	deprecated: ["default"],
   })
   ```

3. Activate each of your schedules again, so that Aiki stores their new hashes. Once you remove `"default"`, Aiki can't recognize a schedule that still has the old one.

4. Keep `"default"` for as long as your app might start a workflow again with a reference ID it used before the switch. After that, use the new hasher alone:

   ```typescript
   hasher: paymentsHasher
   ```

You don't have to wait for runs that are still in progress. They finish normally without `"default"`.

If your hasher uses a secret key, do remove `"default"` in the end. While it's listed, your app still sends the default hash of every workflow input to the server. Aiki doesn't store it, but it can be used to guess the input.

### Replace a Hasher

You can move from one hasher to another in the same way, for example to use a new key. Build a second hasher with the new key and a name of its own, such as `"payments-2027"`, and deploy it in two parts:

```typescript
// First, in every process
switchHashers({ current: paymentsHasher, next: payments2027Hasher });

// Then, when every process runs the version above
switchHashers({ current: payments2027Hasher, deprecated: [paymentsHasher] });
```

Don't change the key of a hasher in place. With the same name, Aiki can't tell the old hashes from the new ones, and runs in progress can no longer find the tasks they've finished.

Before you remove `paymentsHasher`, make sure that:

- Every run that was started with it has finished. Those runs can't continue without it.
- You have activated each of your schedules again.
- Your app won't start a workflow again with a reference ID it used before the switch.

### Keep Several Keys in One Hasher

If you change keys often, you can write one hasher that knows all of them, instead of building a new one each time. Its `hash()` returns an object with a hash for each key, and you write `for()` yourself:

```typescript
const paymentsHasher = hasher({
	name: "payments",
	hash: (input) => ({
		value: hashWithKey("key-2", input),
		deprecatedValues: [hashWithKey("key-1", input)],
	}),
	for: (hash) => {
		const keyId = hash.slice(0, hash.indexOf(":"));
		return hasKey(keyId) ? (input) => hashWithKey(keyId, input) : null;
	},
});
```

`hashWithKey()` and `hasKey()` are functions of yours. `hashWithKey()` starts each hash with the ID of its key, as in `key-2:9f86d081`. `for()` gets the hash without the hasher's name, reads the key ID from it, and returns a function that uses the same key. That way, a run keeps its key until it finishes.

Aiki stores `value`, and also recognizes the hashes in `deprecatedValues` and `nextValues`. Before you use a new key for `value`, deploy its hash in `nextValues` to every process:

```typescript
hash: (input) => ({
	value: hashWithKey("key-2", input),
	nextValues: [hashWithKey("key-3", input)],
}),
```

You can remove an old key once every run that was started with it has finished, you have activated your schedules again, and your app won't start a workflow again with a reference ID it used before the change.

## Next Steps

- **[Codecs](./codecs.md)** - Change the form your payloads are stored in
- **[Reference IDs](./reference-ids.md)** - What happens when you reuse a reference ID
- **[Schedules](../core-concepts/schedules.md)** - How Aiki recognizes a schedule you activate again
