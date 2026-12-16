import { event, workflow } from "@aikirun/workflow";

export const echoV1 = workflow({ name: "echo" }).v("1.0.0", {
	events: {
		ping: event<{ message: string }>(),
	},
	async handler(run) {
		while (true) {
			const response = await run.events.ping.receive({ timeout: { seconds: 10 } });
			if (response.timeout) {
				run.logger.info("Timeout");
				break;
			}
			run.logger.info(response.data.message);
		}
	},
});
