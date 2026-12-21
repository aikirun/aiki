# @aikirun/hasher

Input hashers for Aiki: build one that uses your secret key, and switch hashers on a running app.

## Installation

```bash
npm install @aikirun/hasher
```

## Quick Start

```typescript
import { client } from "@aikirun/client";
import { hasher } from "@aikirun/hasher";

const paymentsHasher = hasher({
	name: "payments",
	// Your function. Equal inputs must get the same hash
	hash: (input) => hmac(input),
});

const aikiClient = client({
	url: "http://localhost:9850",
	hasher: paymentsHasher,
});
```

`switchHashers()` moves a running app to a new hasher. On an app that already has runs or schedules, don't add or change a hasher in one go: see [Change Hashers on a Running App](https://aiki.run/docs/guides/hashers#change-hashers-on-a-running-app).

## Documentation

See the [Hashers Guide](https://aiki.run/docs/guides/hashers).

## License

Apache-2.0
