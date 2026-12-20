# @aikirun/codec

Codec adapter for Aiki clients. A codec runs over workflow input, task input and output, workflow output, event data, and schedule input before they leave the process, and decodes on the way back — so the server only ever sees the encoded form.

## Installation

```bash
npm install @aikirun/codec
```

## Quick Start

### `codec()`

Wraps each encoded payload as `{ codecName, body }` and unwraps that envelope on decode, so the stored form always records which codec produced it:

```typescript
import { client } from "@aikirun/client";
import { codec } from "@aikirun/codec";

const gzip = codec({
	name: "gzip",
	encode: (payload) => compress(payload),
	decode: (encoded) => decompress(encoded),
});

const aiki = client({
	url: "http://localhost:9876",
	codec: gzip,
});
```

### `pipeCodecs()`

Runs codecs in order on encode and reverses them on decode — for example compress, then encrypt, then offload:

```typescript
import { codec, pipeCodecs } from "@aikirun/codec";

const stacked = pipeCodecs(compress, encrypt, offloadToS3);
```

### `switchCodecs()`

Always encodes with the current codec. On decode it reads the stored `codecName` and runs only the member that wrote that value, so you can move to a new codec and still read payloads written by the old one:

```typescript
import { codec, switchCodecs } from "@aikirun/codec";

const v1 = codec({ name: "v1", encode, decode });
const v2 = codec({ name: "v2", encode: encodeV2, decode: decodeV2 });

// First, in every process: still writes v1, but can already read v2
switchCodecs({ current: v1, next: v2 });

// Then, when every process runs the version above: writes v2, and still reads v1
switchCodecs({ current: v2, deprecated: [v1] });
```

If you skip the first part, processes that still run the old code can't read v2 payloads during the deploy.

### Writing Your Own Encryption

[`@aikirun/encryption`](https://www.npmjs.com/package/@aikirun/encryption) has a ready-made codec for encryption. If you encrypt with your own `codec()` instead, set `encrypts: true`, and give your clients a hasher that uses your key, built with `hasher()` from [`@aikirun/hasher`](https://www.npmjs.com/package/@aikirun/hasher):

```typescript
import { client } from "@aikirun/client";
import { codec } from "@aikirun/codec";
import { hasher } from "@aikirun/hasher";

const myEncryption = codec({
	name: "my-encryption",
	encode: (payload) => encrypt(payload),
	decode: (encoded) => decrypt(encoded),
	encrypts: true,
});

const myHasher = hasher({
	name: "my-encryption",
	hash: (input) => hmac(key, input),
});

const aiki = client({ url: "http://localhost:9876", codec: myEncryption, hasher: myHasher });
```

Without `encrypts: true`, TypeScript can't tell that your codec encrypts, so it won't ask for the hasher.

## Documentation

See the [Codecs Guide](https://aiki.run/docs/guides/codecs) for changing codecs on a running app, and for setting a codec on one workflow or task.

## License

Apache-2.0
