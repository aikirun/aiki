import { client } from "@aikirun/client";
import { inMemoryTimerPriorityQueue } from "@aikirun/memory";
import { database, server } from "@aikirun/server";
import { worker } from "@aikirun/worker";
import * as srvx from "srvx";

import { withDashboardCorsHeaders } from "./cors";
import { trialV1 } from "./workflows/subscription-trial";

// #region server
const databasePath = process.env.DATABASE_PATH;
if (!databasePath) {
  throw new Error("DATABASE_PATH is not set. Check your .env file.");
}

const aikiServer = server({
  db: database({ provider: "sqlite", path: databasePath }),
  timerPriorityQueue: inMemoryTimerPriorityQueue(),
});
const runtimeHandle = aikiServer.runtime.start(); // [!docs hide-binding]
// #endregion server

// #region serve
srvx.serve({
  port: 9850,
  hostname: "127.0.0.1",
  fetch: withDashboardCorsHeaders(aikiServer.handler),
});
// #endregion serve

// #region worker
const aikiClient = client({ handler: aikiServer.handler });
const workerHandle = worker({ workflows: [trialV1] }).start(aikiClient); // [!docs hide-binding]
// #endregion worker

const shutdown = async () => {
  await workerHandle.stop();
  await runtimeHandle.stop();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
