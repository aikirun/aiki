import type {
	ChildWorkflowRunInfo,
	TerminalChildWorkflowRunSignal,
	TerminalWorkflowRunState,
	WorkflowRunRecord,
} from "@aikirun/types/workflow/run";
import type { TaskInfo } from "@aikirun/types/workflow/task";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import { edge, tint } from "../../constants/status-colors";

type FailedRunState = Extract<WorkflowRunRecord["state"], { status: "failed" }>;

function shortId(id: string): string {
	return id.length > 10 ? id.slice(-6) : id;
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
	state: FailedRunState;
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

	return (
		<div
			style={{
				display: "flex",
				alignItems: "flex-start",
				gap: 10,
				padding: "9px 14px",
				background: tint("var(--accent-red)"),
				border: `1px solid ${edge("var(--accent-red)")}`,
				borderRadius: "var(--r-panel)",
				marginBottom: 14,
				minWidth: 0,
				fontSize: 12.5,
				lineHeight: "20px",
			}}
		>
			<span aria-hidden="true" style={{ color: "var(--accent-red)", flexShrink: 0 }}>
				✕
			</span>
			<div style={{ flex: "1 1 auto", minWidth: 0, color: "var(--t1)", overflowWrap: "anywhere" }}>
				{subject}
				{subject && message && ": "}
				{message && <span style={{ color: "var(--accent-red)" }}>{message}</span>}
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
			</div>
			{link && (
				<Link
					to={link.to}
					style={{
						flexShrink: 0,
						fontSize: 12,
						fontWeight: 600,
						color: "var(--accent-ink)",
						textDecoration: "none",
						whiteSpace: "nowrap",
					}}
				>
					{link.label} →
				</Link>
			)}
		</div>
	);
}
