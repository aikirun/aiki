import type {
	ChildWorkflowRunInfo,
	EventInfo,
	EventWaitTimeout,
	TerminalChildWorkflowRunSignal,
	TerminalWorkflowRunStatus,
	WorkflowRunRecord,
} from "@aikirun/types/workflow/run";
import type { TaskInfo } from "@aikirun/types/workflow/task";
import type { CSSProperties } from "react";
import { memo, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";

import { describeChildFailure } from "./RunFailure";
import { TaskDetail } from "./TaskDetail";
import { useWorkflowRun } from "../../api/hooks";
import {
	edge,
	TASK_STATUS_COLORS,
	TASK_STATUS_GLYPHS,
	tint,
	WORKFLOW_RUN_STATUS_COLORS,
} from "../../constants/status-colors";
import { useHistoryEntryOpenState } from "../../hooks/use-history-entry-open-state";
import { CopyButton } from "../common/CopyButton";
import { DataBlock, EncodedChip } from "../common/DataBlock";
import { StatusBadge } from "../common/StatusBadge";
import { chipNeutral, chipStatus, eyebrow, LIST_ROWS } from "../common/ui";

interface ExecutionTabProps {
	run: WorkflowRunRecord;
	scrollToTaskId?: string | null;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function shortId(id: string): string {
	return id.length > 10 ? id.slice(-6) : id;
}

/** The same eight characters a replay divergence error shows, so a hash copied from the error can be found on the page. */
function shortHash(inputHash: string): string {
	return inputHash.slice(-8);
}

/**
 * Clock time, gaining a date once the instant is not today — a bare "06:12:07" on a run that ended
 * last week says nothing about when it happened.
 */
function fmtTime(ts: number): string {
	const at = new Date(ts);
	const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
	const now = new Date();
	const isToday =
		at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate();
	return isToday ? time : `${at.toLocaleDateString([], { day: "2-digit", month: "2-digit" })} ${time}`;
}

function timeUntil(ts: number): string {
	const d = ts - Date.now();
	if (d <= 0) return "now";
	if (d < 60_000) return `${Math.floor(d / 1000)}s`;
	if (d < 3_600_000) return `${Math.floor(d / 60_000)}m`;
	return `${Math.floor(d / 3_600_000)}h`;
}

function ChevronIcon({ open }: { open: boolean }) {
	return (
		<svg
			width="14"
			height="14"
			viewBox="0 0 14 14"
			fill="none"
			stroke="var(--t3)"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			style={{ flexShrink: 0, transition: "transform .15s", transform: open ? "rotate(180deg)" : "none" }}
		>
			<polyline points="3.5 5 7 8.5 10.5 5" />
		</svg>
	);
}

// ── Root component ────────────────────────────────────────────────────────────

export function ExecutionTab({ run, scrollToTaskId }: ExecutionTabProps) {
	const tasks = Object.values(run.tasks).flat();
	const childWorkflows = Object.values(run.childWorkflowRuns).flat();
	const eventEntries = Object.entries(run.eventsOrWaitTimeouts);

	const awaitingChildId = run.state.status === "awaiting_child_workflow" ? run.state.childWorkflowRunId : undefined;

	const hasContent = tasks.length > 0 || childWorkflows.length > 0 || eventEntries.length > 0;

	if (!hasContent) {
		return <div style={{ padding: 36, textAlign: "center", color: "var(--t3)", fontSize: 13 }}>No execution data</div>;
	}

	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
			{tasks.length > 0 && (
				<>
					<SectionHeader label="Tasks" />
					{tasks.map((task) => (
						<TaskCard
							key={task.id}
							task={task}
							scrollTo={scrollToTaskId === task.id}
							clientCodecApplied={run.clientCodecApplied}
						/>
					))}
				</>
			)}
			{childWorkflows.length > 0 && (
				<>
					<SectionHeader label="Child Workflows" />
					{childWorkflows.map((child) => (
						<ChildWorkflowCard
							key={child.id}
							child={child}
							terminalSignal={run.terminalChildWorkflowRunSignals[child.id]}
							isAwaited={child.id === awaitingChildId}
						/>
					))}
				</>
			)}
			{eventEntries.length > 0 && (
				<>
					<SectionHeader label="Events" />
					{eventEntries.map(([name, eventsOrWaitTimeouts]) => (
						<EventRow
							key={name}
							name={name}
							eventsOrWaitTimeouts={eventsOrWaitTimeouts}
							isWaiting={run.state.status === "awaiting_event" && run.state.eventName === name}
							timeoutAt={run.state.status === "awaiting_event" ? run.state.timeoutAt : undefined}
						/>
					))}
				</>
			)}
		</div>
	);
}

function SectionHeader({ label }: { label: string }) {
	return (
		<div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 18, marginBottom: 6 }}>
			<span style={eyebrow()}>{label}</span>
			<div style={{ flex: 1, height: 1, background: "var(--b0)" }} />
		</div>
	);
}

// ── Task card ─────────────────────────────────────────────────────────────────

// Back and forward restore the place the reader left, so a task link scrolls only the first time its history entry is shown.
const locationKeysScrolledToTask = new Set<string>();

const TaskCard = memo(function TaskCard({
	task,
	scrollTo,
	clientCodecApplied,
}: {
	task: TaskInfo;
	scrollTo: boolean;
	clientCodecApplied: boolean;
}) {
	const [isOpen, setIsOpen] = useHistoryEntryOpenState(`task-card:${task.id}`, false);
	const [isScrollPending, setIsScrollPending] = useState(false);
	const { key: locationKey } = useLocation();
	const ref = useRef<HTMLDivElement>(null);

	const color = TASK_STATUS_COLORS[task.state.status];
	const glyph = TASK_STATUS_GLYPHS[task.state.status];
	const attempts = task.attempts;

	useEffect(() => {
		if (scrollTo && !locationKeysScrolledToTask.has(locationKey)) {
			locationKeysScrolledToTask.add(locationKey);
			setIsOpen(true);
			setIsScrollPending(true);
		}
	}, [scrollTo, locationKey, setIsOpen]);

	// The card grows when its payloads load, so scrolling earlier leaves part of it off screen.
	const scrollIntoViewOnce = () => {
		setIsScrollPending(false);
		ref.current?.scrollIntoView({ behavior: "smooth", block: "start" });
	};

	return (
		<div ref={ref} id={`task-${task.id}`} style={{ scrollMarginTop: 16 }}>
			{/* The task name is the toggle; the copy buttons sit beside it, not inside it. */}
			<div
				style={{
					position: "relative",
					display: "flex",
					alignItems: "center",
					gap: 10,
					padding: "11px 16px",
					background: "var(--s1)",
					border: "1px solid var(--b0)",
					borderRadius: isOpen ? "var(--r-card) var(--r-card) 0 0" : "var(--r-card)",
					boxShadow: isOpen ? "none" : "var(--shadow-card)",
					cursor: "pointer",
					transition: "background-color .16s ease, border-color .16s ease",
				}}
			>
				<div
					className={task.state.status === "running" ? "anim-blink" : undefined}
					style={{
						width: 24,
						height: 24,
						borderRadius: "50%",
						background: tint(color),
						border: `1.5px solid ${edge(color)}`,
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
						fontSize: 10,
						color,
						flexShrink: 0,
					}}
				>
					{glyph}
				</div>

				<div style={{ flex: 1, minWidth: 0 }}>
					<div style={{ display: "flex", alignItems: "center", gap: 6 }}>
						<button
							type="button"
							className="row-target"
							aria-expanded={isOpen}
							onClick={() => setIsOpen(!isOpen)}
							style={{
								background: "none",
								border: "none",
								padding: 0,
								cursor: "pointer",
								fontFamily: "var(--mono)",
								fontSize: 12,
								fontWeight: 600,
								color: "var(--t0)",
								textAlign: "left",
							}}
						>
							{task.name}
						</button>
						{attempts > 1 && (
							<span style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--accent-orange)" }}>
								×{attempts}
							</span>
						)}
					</div>
					<div style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 1 }}>
						<span style={{ fontFamily: "var(--mono)", fontSize: 9.5, color: "var(--t3)" }}>
							<span style={{ opacity: 0.62 }}>ID</span> {shortId(task.id)}
						</span>
						<CopyButton text={task.id} />
						<span style={{ fontSize: 9.5, color: "var(--b0)", marginLeft: -2, marginRight: 2 }}>•</span>
						<span style={{ fontFamily: "var(--mono)", fontSize: 9.5, color: "var(--t3)" }}>
							<span style={{ opacity: 0.62 }}>HASH</span> {shortHash(task.inputHash)}
						</span>
						<CopyButton text={task.inputHash} />
					</div>
				</div>

				<ChevronIcon open={isOpen} />
			</div>

			{isOpen && (
				<div
					style={{
						background: "var(--s1)",
						border: "1px solid var(--b0)",
						borderTop: "none",
						borderRadius: "0 0 var(--r-card) var(--r-card)",
						boxShadow: "var(--shadow-card)",
						padding: "4px 16px 16px",
					}}
				>
					<TaskDetail
						task={task}
						color={color}
						clientCodecApplied={clientCodecApplied}
						earlierAttempt={undefined}
						onLoaded={isScrollPending ? scrollIntoViewOnce : undefined}
					/>
				</div>
			)}
		</div>
	);
});

// ── Child workflows ───────────────────────────────────────────────────────────

function resolveChildStatus(terminalSignal: TerminalChildWorkflowRunSignal | undefined): {
	status: TerminalWorkflowRunStatus | "running";
	resolvedSignal: TerminalChildWorkflowRunSignal | null;
} {
	if (terminalSignal) {
		return { status: terminalSignal.state.status, resolvedSignal: terminalSignal };
	}
	return { status: "running", resolvedSignal: null };
}

function childStatusColor(status: TerminalWorkflowRunStatus | "running"): string {
	if (status === "completed") return WORKFLOW_RUN_STATUS_COLORS.completed;
	if (status === "failed") return WORKFLOW_RUN_STATUS_COLORS.failed;
	if (status === "cancelled") return WORKFLOW_RUN_STATUS_COLORS.cancelled;
	return WORKFLOW_RUN_STATUS_COLORS.running;
}

function childStatusGlyph(status: TerminalWorkflowRunStatus | "running"): string {
	if (status === "completed") return "✓";
	if (status === "failed") return "✕";
	if (status === "cancelled") return "⊘";
	return "⑂";
}

function ChildWorkflowCard({
	child,
	terminalSignal,
	isAwaited,
}: {
	child: ChildWorkflowRunInfo;
	terminalSignal: TerminalChildWorkflowRunSignal | undefined;
	isAwaited: boolean;
}) {
	const [isOpen, setIsOpen] = useHistoryEntryOpenState(`child-card:${child.id}`, false);
	const { status, resolvedSignal } = resolveChildStatus(terminalSignal);
	const color = childStatusColor(status);
	const glyph = childStatusGlyph(status);
	// Only the child's own run record says whether the client's codec wrote its output.
	const { data: childRunData } = useWorkflowRun(isOpen && status === "completed" ? child.id : "");
	const outcome = resolvedSignal
		? describeChildOutcome(resolvedSignal, childRunData?.run.clientCodecApplied ?? false)
		: undefined;
	const hasOutcome = outcome !== undefined;

	return (
		<div
			style={{
				background: isAwaited ? tint("var(--accent-purple)") : "var(--s1)",
				border: `1px solid ${isAwaited ? edge("var(--accent-purple)") : "var(--b0)"}`,
				borderRadius: "var(--r-card)",
				boxShadow: "var(--shadow-card)",
				overflow: "hidden",
			}}
		>
			{/* Header row — the child's name expands it when there is output to show */}
			<div
				style={{
					position: "relative",
					display: "flex",
					alignItems: "flex-start",
					gap: 10,
					padding: "10px 14px",
					minWidth: 0,
					cursor: hasOutcome ? "pointer" : "default",
				}}
			>
				<div
					className={status === "running" ? "anim-blink" : undefined}
					style={{
						width: 24,
						height: 24,
						borderRadius: "50%",
						background: tint(color),
						border: `1.5px solid ${edge(color)}`,
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
						fontSize: 10,
						color,
						flexShrink: 0,
					}}
				>
					{glyph}
				</div>

				<div style={{ flex: "1 1 auto", minWidth: 0 }}>
					<div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
						{hasOutcome ? (
							<button
								type="button"
								className="row-target"
								aria-expanded={isOpen}
								onClick={() => setIsOpen(!isOpen)}
								style={{
									background: "none",
									border: "none",
									padding: 0,
									cursor: "pointer",
									fontFamily: "var(--mono)",
									fontSize: 12,
									fontWeight: 600,
									color: "var(--t0)",
									textAlign: "left",
									minWidth: 0,
									overflow: "hidden",
									textOverflow: "ellipsis",
									whiteSpace: "nowrap",
									maxWidth: "100%",
								}}
							>
								{child.name}
							</button>
						) : (
							<span
								style={{
									fontFamily: "var(--mono)",
									fontSize: 12,
									fontWeight: 600,
									color: "var(--t0)",
									minWidth: 0,
									overflow: "hidden",
									textOverflow: "ellipsis",
									whiteSpace: "nowrap",
									maxWidth: "100%",
								}}
							>
								{child.name}
							</span>
						)}
						<span style={chipNeutral()}>v{child.versionId}</span>
						{isAwaited && <span style={{ ...chipStatus("var(--accent-purple)"), fontSize: 9.5 }}>awaiting</span>}
						{resolvedSignal && <StatusBadge status={status as TerminalWorkflowRunStatus} size="sm" />}
						{/*
						 * The link travels with the chips rather than sitting opposite them:
						 * held out to the right it takes its width off this column, and the
						 * column is what the name and the two ids have to fit inside.
						 */}
						<Link
							to={`/runs/${child.id}`}
							onClick={(e) => e.stopPropagation()}
							style={{
								position: "relative",
								zIndex: 1,
								background: tint("var(--accent-sky)"),
								border: `1px solid ${edge("var(--accent-sky)")}`,
								color: "var(--accent-sky)",
								fontFamily: "var(--sans)",
								fontSize: 11.5,
								fontWeight: 600,
								padding: "4px 10px",
								borderRadius: "var(--r-chip)",
								textDecoration: "none",
								whiteSpace: "nowrap",
								flexShrink: 0,
								display: "inline-flex",
								alignItems: "center",
								gap: 4,
							}}
						>
							View run →
						</Link>
					</div>
					<div style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 2, flexWrap: "wrap" }}>
						<span style={{ fontFamily: "var(--mono)", fontSize: 9.5, color: "var(--t3)", whiteSpace: "nowrap" }}>
							{shortId(child.id)}
						</span>
						<CopyButton text={child.id} />
						{child.referenceId !== undefined ? (
							<div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
								<span
									title={child.referenceId}
									style={{
										fontFamily: "var(--mono)",
										fontSize: 9.5,
										color: "var(--t3)",
										maxWidth: 240,
										overflow: "hidden",
										textOverflow: "ellipsis",
										whiteSpace: "nowrap",
									}}
								>
									· <span style={{ opacity: 0.62 }}>REF</span> {child.referenceId}
								</span>
								<CopyButton text={child.referenceId} title="Copy reference ID" />
							</div>
						) : (
							<>
								<span style={{ fontFamily: "var(--mono)", fontSize: 9.5, color: "var(--t3)", whiteSpace: "nowrap" }}>
									· {shortHash(child.inputHash)}
								</span>
								<CopyButton text={child.inputHash} />
							</>
						)}
					</div>
				</div>

				{hasOutcome && <ChevronIcon open={isOpen} />}
			</div>

			{isOpen && outcome && (
				<div style={{ padding: "2px 14px 14px", minWidth: 0 }}>
					<DataBlock
						label={outcome.label}
						text={outcome.text}
						tone={outcome.tone}
						labelColor={outcome.labelColor}
						encoded={outcome.encoded}
					/>
				</div>
			)}
		</div>
	);
}

interface ChildOutcome {
	label: string;
	text: string;
	tone: string | undefined;
	labelColor: string | undefined;
	encoded: boolean;
}

function describeChildOutcome(
	signal: TerminalChildWorkflowRunSignal,
	clientCodecApplied: boolean
): ChildOutcome | undefined {
	const childState = signal.state;
	switch (childState.status) {
		case "completed":
			return {
				label: "Output",
				text: childState.output !== undefined ? JSON.stringify(childState.output, null, 2) : "void",
				tone: undefined,
				labelColor: undefined,
				encoded: clientCodecApplied || childState.definitionOutputCodecApplied,
			};
		case "failed":
			return {
				label: "Error",
				text: describeChildFailure(childState),
				tone: "var(--on-code-red)",
				labelColor: "var(--accent-red)",
				encoded: false,
			};
		case "cancelled":
			if (!childState.explanation) {
				return undefined;
			}
			return {
				label: "Cancelled",
				text: childState.explanation,
				tone: "var(--on-code-gray)",
				labelColor: undefined,
				encoded: false,
			};
		default:
			return childState satisfies never;
	}
}

// ── Events ────────────────────────────────────────────────────────────────────

function EventRow({
	name,
	eventsOrWaitTimeouts,
	isWaiting,
	timeoutAt,
}: {
	name: string;
	eventsOrWaitTimeouts: (EventInfo | EventWaitTimeout)[];
	isWaiting: boolean;
	timeoutAt?: number;
}) {
	const hasEventsOrWaitTimeouts = eventsOrWaitTimeouts.length > 0;
	const [isOpen, setIsOpen] = useHistoryEntryOpenState(`event-row:${name}`, false);

	let eventCount = 0;
	let timeoutCount = 0;
	for (const eventOrWaitTimeout of eventsOrWaitTimeouts) {
		if (eventOrWaitTimeout.type === "event") {
			eventCount++;
		} else {
			timeoutCount++;
		}
	}

	return (
		<div>
			{/* Header card — the event name expands its events and timeouts */}
			<div
				style={{
					position: "relative",
					display: "flex",
					alignItems: "center",
					gap: 10,
					padding: "12px 16px",
					background: isWaiting ? tint("var(--accent-pink)") : "var(--s1)",
					border: `1px solid ${isWaiting ? edge("var(--accent-pink)") : "var(--b0)"}`,
					borderRadius: isOpen ? "var(--r-card) var(--r-card) 0 0" : "var(--r-card)",
					boxShadow: isOpen ? "none" : "var(--shadow-card)",
					cursor: hasEventsOrWaitTimeouts ? "pointer" : "default",
					transition: "background-color .16s ease, border-color .16s ease",
				}}
			>
				<svg
					width="16"
					height="16"
					viewBox="0 0 16 16"
					fill="none"
					stroke="var(--accent-pink)"
					strokeWidth="1.4"
					strokeLinecap="round"
					strokeLinejoin="round"
					style={{ flexShrink: 0 }}
				>
					<path d="M8 1.5v1M8 13a1.5 1.5 0 0 1-1.5 1.5h3A1.5 1.5 0 0 1 8 13Zm0 0V12M12 7c0-2.2-1.8-4-4-4S4 4.8 4 7c0 2.5-1.5 4-2 5h12c-.5-1-2-2.5-2-5Z" />
				</svg>
				{hasEventsOrWaitTimeouts ? (
					<button
						type="button"
						className="row-target"
						aria-expanded={isOpen}
						onClick={() => setIsOpen(!isOpen)}
						title={name}
						style={{
							background: "none",
							border: "none",
							padding: 0,
							cursor: "pointer",
							fontFamily: "var(--mono)",
							fontSize: 12,
							fontWeight: 600,
							color: "var(--t0)",
							textAlign: "left",
							/* Shrinks and truncates rather than pushing the chevron out of the card. */
							flex: "0 1 auto",
							minWidth: 0,
							overflow: "hidden",
							textOverflow: "ellipsis",
							whiteSpace: "nowrap",
						}}
					>
						{name}
					</button>
				) : (
					<span
						title={name}
						style={{
							fontFamily: "var(--mono)",
							fontSize: 12,
							fontWeight: 600,
							color: "var(--t0)",
							flex: "0 1 auto",
							minWidth: 0,
							overflow: "hidden",
							textOverflow: "ellipsis",
							whiteSpace: "nowrap",
						}}
					>
						{name}
					</span>
				)}
				{isWaiting && <span style={{ ...chipStatus("var(--accent-pink)"), fontSize: 9.5 }}>waiting</span>}
				<span style={{ flex: 1 }} />
				{isWaiting && timeoutAt !== undefined && <EventTimeoutCountdown timeoutAt={timeoutAt} />}
				{hasEventsOrWaitTimeouts && (
					<span style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--t3)", whiteSpace: "nowrap" }}>
						{eventCount > 0 && `${eventCount} event${eventCount === 1 ? "" : "s"}`}
						{eventCount > 0 && timeoutCount > 0 && " · "}
						{timeoutCount > 0 && `${timeoutCount} timeout${timeoutCount === 1 ? "" : "s"}`}
					</span>
				)}
				{hasEventsOrWaitTimeouts && <ChevronIcon open={isOpen} />}
			</div>

			{/* Expanded events and timeouts */}
			{isOpen && hasEventsOrWaitTimeouts && (
				<div
					className={LIST_ROWS}
					style={{
						background: "var(--s1)",
						border: "1px solid var(--b0)",
						borderTop: "none",
						borderRadius: "0 0 var(--r-card) var(--r-card)",
						boxShadow: "var(--shadow-card)",
						overflow: "hidden",
					}}
				>
					{eventsOrWaitTimeouts.map((eventOrWaitTimeout) => (
						<EventOrWaitTimeoutRow
							key={
								eventOrWaitTimeout.type === "event"
									? `e-${eventOrWaitTimeout.sentAt}`
									: `t-${eventOrWaitTimeout.timedOutAt}`
							}
							openStateKey={`event-row:${name}`}
							eventOrWaitTimeout={eventOrWaitTimeout}
						/>
					))}
				</div>
			)}
		</div>
	);
}

function EventTimeoutCountdown({ timeoutAt }: { timeoutAt: number }) {
	const [label, setLabel] = useState(() => timeUntil(timeoutAt));
	useEffect(() => {
		const interval = setInterval(() => setLabel(timeUntil(timeoutAt)), 1000);
		return () => clearInterval(interval);
	}, [timeoutAt]);
	return <span style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--accent-pink)" }}>timeout {label}</span>;
}

function EventOrWaitTimeoutRow({
	openStateKey,
	eventOrWaitTimeout,
}: {
	openStateKey: string;
	eventOrWaitTimeout: EventInfo | EventWaitTimeout;
}) {
	const isEvent = eventOrWaitTimeout.type === "event";
	const at = isEvent ? eventOrWaitTimeout.sentAt : eventOrWaitTimeout.timedOutAt;
	const [isOpen, setIsOpen] = useHistoryEntryOpenState(`${openStateKey}:${eventOrWaitTimeout.type}:${at}`, false);
	const color = isEvent ? "var(--accent-green)" : "var(--accent-orange)";
	const label = isEvent ? "Sent" : "Timed out";
	const reference = isEvent ? eventOrWaitTimeout.reference : undefined;
	const data = isEvent ? eventOrWaitTimeout.data : undefined;
	const isDataEncoded = isEvent && eventOrWaitTimeout.clientCodecApplied;
	const labelStyle: CSSProperties = { fontSize: 10.5, fontWeight: 600, color, minWidth: 56, flexShrink: 0 };

	return (
		// The hover background sits on the outer element so the divider drawn on it stays visible.
		<div className={data !== undefined ? "list-row" : undefined}>
			<div style={{ position: "relative", display: "flex", alignItems: "center", gap: 8, padding: "8px 16px" }}>
				<span style={{ color, fontSize: 10, width: 12, textAlign: "center", flexShrink: 0 }}>
					{isEvent ? "✓" : "⏱"}
				</span>
				{data !== undefined ? (
					<button
						type="button"
						className="row-target"
						aria-expanded={isOpen}
						onClick={() => setIsOpen(!isOpen)}
						style={{
							background: "none",
							border: "none",
							padding: 0,
							cursor: "pointer",
							textAlign: "left",
							...labelStyle,
						}}
					>
						{label}
					</button>
				) : (
					<span style={labelStyle}>{label}</span>
				)}
				<span
					title={new Date(at).toLocaleString()}
					style={{
						position: "relative",
						zIndex: 1,
						fontFamily: "var(--mono)",
						fontSize: 10,
						color: "var(--t3)",
						flexShrink: 0,
					}}
				>
					{fmtTime(at)}
				</span>
				{reference?.id && (
					<span style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
						<span style={{ fontFamily: "var(--mono)", fontSize: 9.5, color: "var(--t3)" }}>
							ref:{shortId(reference.id)}
						</span>
						<CopyButton text={reference.id} />
					</span>
				)}
				{data !== undefined && isDataEncoded && <EncodedChip />}
				{data !== undefined && (
					<span
						style={{
							fontFamily: "var(--mono)",
							fontSize: 10.5,
							color: "var(--t2)",
							minWidth: 0,
							overflow: "hidden",
							textOverflow: "ellipsis",
							whiteSpace: "nowrap",
						}}
					>
						{JSON.stringify(data)}
					</span>
				)}
				<span style={{ flex: 1 }} />
				{data !== undefined && <ChevronIcon open={isOpen} />}
			</div>
			{isOpen && data !== undefined && (
				<div style={{ padding: "0 16px 12px 36px" }}>
					<DataBlock text={JSON.stringify(data, null, 2)} />
				</div>
			)}
		</div>
	);
}
