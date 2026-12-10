import { client } from "@aikirun/client";

import { trialV1 } from "../workflows/subscription-trial";

// #region start
const aikiClient = client({ url: "http://localhost:9850" });
const handle = await trialV1.start(aikiClient, { userId: "user-123" });
// #endregion start
console.log(`Started run ${handle.run.id}`);
