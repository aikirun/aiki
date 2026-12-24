import { toMilliseconds } from "@aikirun/lib/duration";
import type { Logger } from "@aikirun/lib/logger";
import { INTERNAL } from "@aikirun/types/symbols";
import type { EventName, EventReceiveOptions, EventReceiveResult, WorkflowRunId } from "@aikirun/types/workflow/run";
import { WorkflowRunSuspendedError } from "@aikirun/types/workflow/run";

import type { EventData, EventsDefinition } from "./definition";
import { noopCodec, resolveAppliedClientCodec, toOpaquePayloadCodec } from "../codec";
import type { WorkflowRunHandle } from "../handle/workflow-run";

export type EventReceivers<TEvents extends EventsDefinition> = {
	[Name in keyof TEvents]: EventReceiver<EventData<TEvents[Name]>>;
};

export interface EventReceiver<Data> {
	receive(options?: EventReceiveOptions<false>): Promise<EventReceiveResult<Data, false>>;
	receive(options: EventReceiveOptions<true>): Promise<EventReceiveResult<Data, true>>;
}

export function createEventReceivers<TEvents extends EventsDefinition>(
	handle: WorkflowRunHandle<unknown, unknown, TEvents>,
	eventsDefinition: TEvents,
	logger: Logger
): EventReceivers<TEvents> {
	const receivers = {} as EventReceivers<TEvents>;

	for (const eventName of Object.keys(eventsDefinition)) {
		const receiver = createEventReceiver(
			handle,
			eventName as EventName,
			logger.child({ "aiki.eventName": eventName })
		) as EventReceiver<EventData<TEvents[keyof TEvents]>>;
		receivers[eventName as keyof TEvents] = receiver;
	}

	return receivers;
}

function createEventReceiver<TEvents extends EventsDefinition, Data>(
	handle: WorkflowRunHandle<unknown, unknown, TEvents>,
	eventName: EventName,
	logger: Logger
): EventReceiver<Data> {
	let nextIndex = 0;

	async function receive(options?: EventReceiveOptions<false>): Promise<EventReceiveResult<Data, false>>;
	async function receive(options: EventReceiveOptions<true>): Promise<EventReceiveResult<Data, true>>;
	async function receive(options?: EventReceiveOptions<boolean>): Promise<EventReceiveResult<Data, boolean>> {
		return handle[INTERNAL].executeIfAllowed(async () => {
			const eventsOrWaitTimeouts = handle.run.eventsOrWaitTimeouts[eventName] ?? [];

			const eventOrWaitTimeout = eventsOrWaitTimeouts[nextIndex];
			if (eventOrWaitTimeout) {
				nextIndex++;

				if (eventOrWaitTimeout.type === "timeout") {
					logger.debug("Timed out waiting for event");
					return { timeout: true, timedOutAt: eventOrWaitTimeout.timedOutAt };
				}

				// The data decodes by its sender's declaration, not the run's: the sender's client
				// wrote it, and that client may hold a codec this run's creator did not, or vice versa.
				const clientCodec = resolveAppliedClientCodec(handle[INTERNAL].client, {
					runId: handle.run.id as WorkflowRunId,
					clientCodecApplied: eventOrWaitTimeout.clientCodecApplied,
				});
				const codec = clientCodec ? toOpaquePayloadCodec(clientCodec) : noopCodec;
				logger.debug("Event received");
				return {
					timeout: false,
					data: (await codec.decode(eventOrWaitTimeout.data)) as Data,
					sentAt: eventOrWaitTimeout.sentAt,
				};
			}

			const timeoutInMs = options?.timeout && toMilliseconds(options.timeout);

			await handle[INTERNAL].transitionStateOptimistic({
				status: "awaiting_event",
				eventName,
				timeoutInMs,
			});
			logger.debug("Waiting for event", {
				...(timeoutInMs !== undefined ? { "aiki.timeoutInMs": timeoutInMs } : {}),
			});
			throw new WorkflowRunSuspendedError(handle.run.id as WorkflowRunId);
		});
	}

	return { receive };
}
