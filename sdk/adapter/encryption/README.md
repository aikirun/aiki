# @aikirun/encryption

Payload encryption for Aiki clients, using AES-256-GCM.

## Installation

```bash
npm install @aikirun/encryption
```

## Quick Start

```typescript
import { client } from "@aikirun/client";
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

Give the `codec` and the `hasher` to every client: the ones that start workflows or send events, and the ones your workers use. On an app that's already running, see [Change Codecs on a Running App](https://aiki.run/docs/guides/codecs#change-codecs-on-a-running-app) and [Add a Hasher](https://aiki.run/docs/guides/hashers#add-a-hasher) first.

## Documentation

See [Encrypt Payloads](https://aiki.run/docs/guides/codecs#encrypt-payloads) in the Codecs Guide.

## License

Apache-2.0
