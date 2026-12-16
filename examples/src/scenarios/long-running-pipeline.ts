import { delay } from "@aikirun/lib/async";

import { runWithWorker } from "../runner";
import { longRunningPipelineV1 } from "../workflows/long-running-pipeline";

await runWithWorker([longRunningPipelineV1], async (client) => {
	const handle = await longRunningPipelineV1.start(client);
	// Wait for it to reach the approval stage, then approve
	await delay(35_000);
	await handle.events.approval.send({ approver: "admin@example.com" });
	const result = await handle.wait();
	if (result.state.status === "completed") {
		client.logger.info("Pipeline complete", result.state.output);
	}
});
