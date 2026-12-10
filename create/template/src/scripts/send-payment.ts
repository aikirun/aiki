import { client } from "@aikirun/client";

import { trialV1 } from "../workflows/subscription-trial";

const runId = process.argv[2];
if (!runId) {
  throw new Error("Pass the run id as the first argument");
}

const aikiClient = client({ url: "http://localhost:9850" });
// #region send
await trialV1.events.paymentReceived.send(aikiClient, runId);
// #endregion send
console.log(`Sent the payment to run ${runId}`);
