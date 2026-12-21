# @aikirun/codec

Codecs for Aiki: encode workflow and task payloads before they leave your process, so the server only stores the encoded form.

## Installation

```bash
npm install @aikirun/codec
```

## Quick Start

```typescript
import { client } from "@aikirun/client";
import { codec } from "@aikirun/codec";

const gzip = codec({
	name: "gzip",
	encode: (payload) => compress(payload),
	decode: (encoded) => decompress(encoded),
});

const aikiClient = client({
	url: "http://localhost:9850",
	codec: gzip,
});
```

`pipeCodecs()` runs several codecs in order, and `switchCodecs()` moves a running app to a new codec. On an app that's already running, see [Change Codecs on a Running App](https://aiki.run/docs/guides/codecs#change-codecs-on-a-running-app) first.

## Documentation

See the [Codecs Guide](https://aiki.run/docs/guides/codecs).

## License

Apache-2.0
