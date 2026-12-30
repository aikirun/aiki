import type {
	ChildWorkflowRunInfo,
	TerminalChildWorkflowRunSignal,
	TerminalWorkflowRunState,
	WorkflowRunRecord,
} from "@aikirun/types/workflow/run";
import type { TaskInfo } from "@aikirun/types/workflow/task";
import type { ReactNode } from "react";

import { StatusStrip } from "./StatusStrip";
import { WORKFLOW_RUN_STATUS_COLORS } from "../../constants/status-colors";
import { WORKFLOW_STATUS_CONFIG } from "../../constants/workflow-status";

type RunFailureState = Extract<WorkflowRunRecord["state"], { status: "failed" | "awaiting_retry" }>;

function shortId(id: string): string {
	return id.length > 10 ? id.slice(-6) : id;
}

function formatRetryTime(timestampMs: number): string {
	const date = new Date(timestampMs);
	const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
	return date.toDateString() === new Date().toDateString()
		? time
		: `${date.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
}

export function describeChildFailure(childState: Extract<TerminalWorkflowRunState, { status: "failed" }>): string {
	switch (childState.cause) {
		case "self":
			return childState.error.message || "Unknown error";
		case "task":
			return `Task ${childState.taskId} failed`;
		case "child_workflow":
			return `Child workflow ${childState.childWorkflowRunId} failed`;
		default:
			return childState satisfies never;
	}
}

function Name({ children }: { children: ReactNode }) {
	return <span style={{ fontFamily: "var(--mono)", fontWeight: 600, color: "var(--t0)" }}>{children}</span>;
}

export function RunFailure({
	state,
	tasks,
	childWorkflowRuns,
	terminalChildWorkflowRunSignals,
}: {
	state: RunFailureState;
	tasks: TaskInfo[];
	childWorkflowRuns: Record<string, ChildWorkflowRunInfo>;
	terminalChildWorkflowRunSignals: Record<string, TerminalChildWorkflowRunSignal>;
}) {
	let subject: ReactNode;
	let message: string | undefined;
	let stack: string | undefined;
	let link: { to: string; label: string } | undefined;

	switch (state.cause) {
		case "task": {
			const task = tasks.find((candidate) => candidate.id === state.taskId);
			subject = (
				<>
					Task <Name>{task?.name ?? shortId(state.taskId)}</Name> failed
				</>
			);
			if (task && (task.state.status === "failed" || task.state.status === "awaiting_retry")) {
				message = task.state.error.message;
			}
			link = { to: `?tab=execution&task=${state.taskId}`, label: "View task" };
			break;
		}
		case "child_workflow": {
			const childId = state.childWorkflowRunId;
			const childState = terminalChildWorkflowRunSignals[childId]?.state;
			subject = (
				<>
					Child workflow <Name>{childWorkflowRuns[childId]?.name ?? shortId(childId)}</Name> failed
				</>
			);
			if (childState?.status === "failed") {
				message = describeChildFailure(childState);
			}
			link = { to: `/runs/${childId}`, label: "View run" };
			break;
		}
		case "self":
			message = state.error.message || "Unknown error";
			stack = state.error.stack;
			break;
		default:
			return state satisfies never;
	}

	const color = WORKFLOW_RUN_STATUS_COLORS[state.status];

	return (
		<StatusStrip color={color} glyph={WORKFLOW_STATUS_CONFIG[state.status].glyph} link={link}>
			{subject}
			{subject && message && ": "}
			{message && <span style={{ color }}>{message}</span>}
			{state.status === "awaiting_retry" && (
				<div title={new Date(state.nextAttemptAt).toLocaleString()} style={{ fontSize: 11.5, color: "var(--t2)" }}>
					Retries at {formatRetryTime(state.nextAttemptAt)}
				</div>
			)}
			{stack && (
				<details style={{ marginTop: 4 }}>
					<summary style={{ cursor: "pointer", fontSize: 11, color: "var(--t3)" }}>Stack trace</summary>
					<pre
						style={{
							fontFamily: "var(--mono)",
							fontSize: 10.5,
							color: "var(--t2)",
							lineHeight: 1.5,
							whiteSpace: "pre-wrap",
							wordBreak: "break-word",
							margin: "6px 0 0",
						}}
					>
						{stack}
					</pre>
				</details>
			)}
		</StatusStrip>
	);
}
