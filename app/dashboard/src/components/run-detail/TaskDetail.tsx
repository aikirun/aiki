import type { TaskInfo, TaskState, TaskStatus } from "@aikirun/types/workflow/task";
import { useEffect } from "react";

import { useTask } from "../../api/hooks";
import { DataBlock } from "../common/DataBlock";

// Task payloads are not part of the run record; the full detail is fetched per
// task when its details are opened.
export function TaskDetail({
	task,
	color,
	clientCodecApplied,
	earlierAttempt,
	onLoaded,
}: {
	task: TaskInfo;
	color: string;
	clientCodecApplied: boolean;
	earlierAttempt: { number: number; state: TaskState } | undefined;
	onLoaded: (() => void) | undefined;
}) {
	const { data, isPending, isError } = useTask(task);

	useEffect(() => {
		if (!isPending && onLoaded) {
			onLoaded();
		}
	}, [isPending, onLoaded]);

	if (isPending) {
		return <TaskText color={color} text="Loading…" />;
	}
	if (isError || !data) {
		return <TaskText color={color} text="Failed to load task" />;
	}

	const { input, options, state } = data.task;
	const outcome =
		earlierAttempt === undefined
			? describeTaskOutcome(state, clientCodecApplied)
			: describeAttemptOutcome(earlierAttempt.state);
	const maxAttempts = options?.retry && options.retry.type !== "never" ? options.retry.maxAttempts : undefined;

	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
			{earlierAttempt && (
				<div style={{ fontSize: 11.5, color: "var(--t2)" }}>
					Attempt {earlierAttempt.number}
					{maxAttempts !== undefined && ` of ${maxAttempts}`} {ATTEMPT_ENDINGS[earlierAttempt.state.status]}.{" "}
					{LATER_TASK_STATES[task.state.status]}
				</div>
			)}
			<DataBlock
				label="Input"
				text={input !== undefined ? JSON.stringify(input, null, 2) : "(no input)"}
				encoded={clientCodecApplied}
			/>
			{outcome && (
				<DataBlock
					label={outcome.label}
					text={outcome.text}
					tone={outcome.isError ? "var(--on-code-red)" : undefined}
					labelColor={outcome.isError ? "var(--accent-red)" : undefined}
					encoded={outcome.encoded}
				/>
			)}
			{options && <DataBlock label="Options" text={JSON.stringify(options, null, 2)} />}
		</div>
	);
}

function TaskText({ text, color }: { text: string; color: string }) {
	return (
		<pre
			style={{
				fontFamily: "var(--mono)",
				fontSize: 11,
				lineHeight: 1.6,
				whiteSpace: "pre-wrap",
				wordBreak: "break-word",
				color,
				margin: 0,
			}}
		>
			{text}
		</pre>
	);
}

interface TaskOutcome {
	label: string;
	text: string;
	isError: boolean;
	encoded: boolean;
}

function describeTaskOutcome(state: TaskState, clientCodecApplied: boolean): TaskOutcome | undefined {
	switch (state.status) {
		case "completed":
			return {
				label: "Output",
				text: state.output !== undefined ? JSON.stringify(state.output, null, 2) : "(no output)",
				isError: false,
				encoded: clientCodecApplied || state.definitionOutputCodecApplied,
			};
		case "failed":
			return { label: "Error", text: state.error.message || "Unknown error", isError: true, encoded: false };
		case "awaiting_retry":
			return { label: "Error", text: `${state.error.message}\nRetrying…`, isError: true, encoded: false };
		case "running":
		case "discarded":
			return undefined;
		default:
			return state satisfies never;
	}
}

// An earlier attempt's error is kept only on its transition; the task record holds the latest attempt.
function describeAttemptOutcome(state: TaskState): TaskOutcome | undefined {
	switch (state.status) {
		case "awaiting_retry":
		case "failed":
			return { label: "Error", text: state.error.message || "Unknown error", isError: true, encoded: false };
		case "running":
		case "completed":
		case "discarded":
			return undefined;
		default:
			return state satisfies never;
	}
}

const ATTEMPT_ENDINGS: Record<TaskStatus, string> = {
	running: "did not finish",
	awaiting_retry: "failed",
	completed: "completed",
	failed: "failed",
	discarded: "was discarded",
};

const LATER_TASK_STATES: Record<TaskInfo["state"]["status"], string> = {
	running: "The task is running again.",
	awaiting_retry: "The task is waiting to retry.",
	completed: "The task later completed.",
	failed: "The task later failed.",
};
