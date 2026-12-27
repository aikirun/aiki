---
title: Codecs
description: Change the form your workflow data is stored in, for example to compress or encrypt it.
---

Aiki stores the inputs and outputs of your workflows as JSON, just as your code sends them. With a codec, you decide what gets stored instead: `encode()` runs before a payload leaves your process, and `decode()` runs when your code reads it back.

Aiki stores whatever `encode()` returns, and later hands it to `decode()`. You can use this to compress payloads, encrypt them, or keep large ones in your own storage.

## Write a Codec

A codec is a function that returns an `encode()` and a `decode()`. The types are in `@aikirun/types/infra/codec`:

```typescript
type CreateCodec<Encoded> = (context: { logger: Logger }) => Codec<Encoded>;

type Codec<Encoded> = {
	encode(payload: unknown): Promise<Encoded>;
	decode(encoded: unknown): Promise<unknown>;
};
```

This codec compresses payloads with gzip:

```typescript
import { gunzipSync, gzipSync } from "node:zlib";
import { client } from "@aikirun/client";
import type { CreateCodec } from "@aikirun/types/infra/codec";

function compress(payload: unknown) {
	const json = JSON.stringify({ payload });
	return gzipSync(json).toString("base64");
}

function decompress(encoded: string) {
	const json = gunzipSync(Buffer.from(encoded, "base64")).toString();
	return JSON.parse(json).payload;
}

const gzip: CreateCodec<string> = () => ({
	encode: async (payload) => compress(payload),
	decode: async (encoded) => decompress(String(encoded)),
});

const aikiClient = client({
	url: "http://localhost:9850",
	codec: gzip,
});
```

Your workflow code stays the same. Only the stored value changes:

```text
your code passes     { csv: "id,name,price\n1,Lamp,40\n2,Desk,310\n..." }
the server stores    "H4sIAAAAAAAA..."
your handler gets    { csv: "id,name,price\n1,Lamp,40\n2,Desk,310\n..." }
```

`encode()` can return any [plain JSON data](../core-concepts/workflows/index.md#inputs-and-outputs), such as the string here.

Give every client the same codec: the ones in your workers and endpoints, and the ones that start workflows, send events or wait for results.

### Build It with codec()

In most cases, use `codec()` from `@aikirun/codec` instead of writing the whole codec yourself:

```package-install
@aikirun/codec
```

```typescript
import { codec } from "@aikirun/codec";

const gzip = codec({
	name: "gzip",
	encode: compress,
	decode: decompress,
});
```

It stores the name with each value, so the server now has `{ codecName: "gzip", body: "H4sI..." }`. You need that name when you [replace the codec](#replace-a-codec) one day: the server then has values from two codecs, and the name tells your code which one wrote each value.

## What Gets Encoded

The client's codec runs on the inputs and outputs of workflows and tasks, on event data, and on the input of a schedule.

Everything else is stored as it is: the names of your workflows, tasks and events, reference IDs, [attributes](./attributes.md), options, and errors. So if a task throws an error with an email address in its message, that address is stored unencoded.

Aiki also stores a hash of each workflow and task input, which it makes before the codec runs. To change that hash, use a [hasher](./hashers.md).

### Add a Codec to One Workflow or Task

A workflow version or a task can have a codec of its own, for its `input`, its `output`, or both. This workflow keeps its large input in object storage, and the server only gets the object's key:

```typescript
const blobStorage = codec({
	name: "blob-storage",
	encode: async (payload) => {
		const key = crypto.randomUUID();
		await putObject(key, JSON.stringify(payload));
		return { key };
	},
	decode: async ({ key }) => JSON.parse(await getObject(key)),
});

const importCatalogV1 = importCatalog.v("1.0.0", {
	codec: { input: blobStorage },
	async handler(run, input: { products: string[] }) {
		// input.products is the full list, loaded from object storage
	},
});
```

If the client has a codec too, it runs after this one. Here it would encode `{ key }`.

If this codec encrypts, give your clients a [hasher](./hashers.md) that uses a secret key. Without one, Aiki refuses to start the workflow or task. See [When a Codec Is Missing or Fails](#when-a-codec-is-missing-or-fails).

### Leave a Workflow Out

Set `clientCodecPolicy` to `"skip"` to store a workflow's payloads without the client's codec, for example to read them in the dashboard:

```typescript
const ingestMetricsV1 = ingestMetrics
	.v("1.0.0", {
		async handler(run, input: { source: string }) {
			// ...
		},
	})
	.with("clientCodecPolicy", "skip");
```

Events sent to the workflow are still encoded, because that is up to the client that sends them.

A workflow that uses the client's codec can't start a child that skips it, because the data it passes on would be stored unencoded. The parent run fails with `ChildWorkflowRunClientCodecSkippedError`. Start the child with `.with("clientCodecPolicy", "apply")` in that case.

## Encrypt Payloads

`@aikirun/encryption` has a ready-made codec for encryption:

```package-install
@aikirun/encryption
```

```typescript
import { encryption } from "@aikirun/encryption";

const appEncryption = encryption({
	name: "app-encryption",
	// Your function. It must return 32 random bytes from your secret store, or null for an unknown keyId
	key: async (keyId) => loadKey(keyId),
	config: { keyId: "2026-12" },
});

const aikiClient = client({
	url: "http://localhost:9850",
	codec: appEncryption.codec,
	hasher: appEncryption.hasher,
});
```

New values are encrypted with the key in `config.keyId`, using AES-256-GCM. Each value stores the ID of its key, and `key()` is called with that ID when the value is read. The server never gets the keys themselves.

The `hasher` is there because Aiki's default input hashes can be used to [guess an input](./hashers.md). This one makes them with your key. If you leave it out, TypeScript reports an error, and creating the client throws `ClientHasherMissingError`. If your app already has runs or schedules, don't add it in one go: [add it in steps](./hashers.md#add-a-hasher).

If you encrypt with a codec of your own, build it with `codec()` and set `encrypts: true`. The client then asks for a hasher in the same way. [Write a Hasher](./hashers.md#write-a-hasher) shows one that uses a secret key.

Don't change the `name` later. It is stored with every value, and a codec with another name can't read them.

### Rotate a Key

To move from the key `"2026-12"` to `"2027-06"`:

1. Make sure `key()` can return the new key in every process.

2. Announce the new key in every process:

   ```typescript
   config: { keyId: "2026-12", nextKeyId: "2027-06" }
   ```

3. When every process has the announcement, switch:

   ```typescript
   config: { keyId: "2027-06", previousKeyIds: ["2026-12"] }
   ```

4. Activate each of your schedules again, so that Aiki stores their new hashes. Once your app won't start a workflow again with a reference ID it used before the switch, you can remove `previousKeyIds`.

`nextKeyId` and `previousKeyIds` are for the input hashes, which change with the key. To read old values, `key()` has to keep returning the old key for as long as the server has values encrypted with it.

## Combine Codecs

`pipeCodecs()` runs one codec after another. This one compresses a payload and then encrypts it. Decoding goes in the opposite order:

```typescript
import { pipeCodecs } from "@aikirun/codec";

const compressAndEncrypt = pipeCodecs(gzip, appEncryption.codec);
```

The result is a codec like any other, so you can pass it to a client, set it on a workflow, or combine it again. `pipeCodecs()` only takes codecs that have a name, so build your own with `codec()`.

A pipe encrypts if any of its codecs does, so a client that uses this one needs `appEncryption.hasher` too.

## Change Codecs on a Running App

### Add a Codec

Deploy the codec to your workers first, and to the code that starts workflows after that. In the other order, your app starts runs that no worker can read yet, and they have to wait until the workers have the codec.

Runs that were started without the codec keep working. Aiki records that they don't use it, and their payloads stay unencoded.

Schedules from before the change also keep starting runs without the codec, because a schedule stores its input when you activate it. Activate it again to store the input encoded.

### Replace a Codec

`switchCodecs()` writes new values with the `current` codec, and can also read the values of the other codecs you list. To move an app from `gzip` to `brotli`, deploy it in two parts:

```typescript
import { switchCodecs } from "@aikirun/codec";

// First, in every process: still writes gzip, but can already read brotli
switchCodecs({ current: gzip, next: brotli });

// Then, when every process runs the version above: writes brotli
switchCodecs({ current: brotli, deprecated: [gzip] });
```

Keep `gzip` in the list for as long as the server has values it wrote.

If you skip the first part, processes that still run the old code can't read `brotli` values during the deploy. Their workers leave those runs for later, and their `wait()` calls throw.

You can switch to a pipe in the same way. This adds encryption to an app that only compresses:

```typescript
const compressAndEncrypt = pipeCodecs(gzip, appEncryption.codec);

// First
switchCodecs({ current: gzip, next: compressAndEncrypt });

// Then
switchCodecs({ current: compressAndEncrypt, deprecated: [gzip] });
```

From the second part on, the client's codec encrypts, so TypeScript asks for a hasher. [Add it in steps](./hashers.md#add-a-hasher) too.

If you wrote the old codec without `codec()`, its values have no name, and `switchCodecs()` can't read them. Your new `decode()` then has to recognize them itself.

## When a Codec Is Missing or Fails

### In a Worker

If the codec throws, or the worker doesn't have the codec a run needs, the run doesn't fail. The worker logs the error and leaves the run to be [picked up again later](../architecture/workflow-run-claims.md). It continues once a worker can read and write its payloads.

The same happens if a run starts a task or child workflow whose input codec encrypts, and the worker's client has no hasher. The run continues once a worker whose client has a hasher picks it up.

If the codec fails on a task's output, the task runs again, so [make your tasks idempotent](../core-concepts/tasks.md#task-best-practices).

After 24 hours, a run that no worker could continue becomes [stalled](../architecture/stalled-runs.md). Fix the codec, then requeue the run from the dashboard.

### In the Rest of Your App

Starting a workflow or waiting for its result can throw one of these errors, and so can sending an event or activating a schedule:

| Error | Reason |
|--------|-------------|
| `CodecEncodeFailedError` | `encode()` threw, so nothing was sent to the server |
| `CodecDecodeFailedError` | `decode()` threw |
| `ClientCodecMissingError` | The run's output is encoded, but this client has no codec |
| `ClientHasherMissingError` | The workflow's input codec encrypts, but this client has no hasher |

In the first two, `cause` is the error that your codec threw.

## Next Steps

- **[Client](../core-concepts/client.mdx)** - Client configuration, including `codec`
- **[Hashers](./hashers.md)** - Change how Aiki hashes your inputs
- **[Stalled Runs](../architecture/stalled-runs.md)** - Recover runs that no worker could continue
