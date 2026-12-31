import type { ChildWorkflowRunInfo } from "@aikirun/types/workflow/run";
import type { TaskStateTransition, WorkflowRunStateTransition } from "@aikirun/types/workflow/state-transition";
import type { CSSProperties, ReactNode } from "react";
import { Fragment } from "react";
import { Link } from "react-router-dom";

import { TaskDetail } from "./TaskDetail";
import {
	type FoldedRunTransition,
	formatDuration,
	orderRows,
	type RunStateTiming,
	type ScheduledContext,
	type TaskActivity,
	type TimelineLookups,
} from "./timeline-lookups";
import {
	edge,
	TASK_STATUS_COLORS,
	TASK_STATUS_GLYPHS,
	tint,
	WORKFLOW_RUN_STATUS_COLORS,
} from "../../constants/status-colors";
import { WORKFLOW_STATUS_CONFIG } from "../../constants/workflow-status";
import { useHistoryEntryOpenState } from "../../hooks/use-history-entry-open-state";
import { SpinnerIcon } from "../common/Icons";
import { btnSecondary, card, chipStatus, eyebrow, secondaryHover } from "../common/ui";

interface TimelineTabProps {
	transitions: Array<WorkflowRunStateTransition | TaskStateTransition>;
	isLoading: boolean;
	lookups?: TimelineLookups;
	hasOlderTransitions: boolean;
	isLoadingOlderTransitions: boolean;
	onLoadOlderTransitions: () => void;
}

function shortId(id: string): string {
	return id.length > 10 ? id.slice(-6) : id;
}

function fmtTime(ts: number): string {
	return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

/** Day label for the separators, e.g. "28 August". */
function fmtDay(ts: number): string {
	return new Date(ts).toLocaleDateString([], { day: "numeric", month: "long" });
}

/** Compact date for the attempt range when it spans days, e.g. "27/08". */
function fmtShortDate(ts: number): string {
	return new Date(ts).toLocaleDateString([], { day: "2-digit", month: "2-digit" });
}

/** The full instant, for the hover title on every rendered time. */
function fmtFull(ts: number): string {
	return new Date(ts).toLocaleString();
}

function isSameDay(a: number, b: number): boolean {
	const x = new Date(a);
	const y = new Date(b);
	return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

interface Attempt {
	number: number | undefined;
	transitions: Array<WorkflowRunStateTransition | TaskStateTransition>;
	indexOffset: number;
}

function groupIntoAttempts(transitions: Array<WorkflowRunStateTransition | TaskStateTransition>): Attempt[] {
	const attempts: Attempt[] = [];

	for (let i = 0; i < transitions.length; i++) {
		const t = transitions[i];
		const last = attempts[attempts.length - 1];
		// Only workflow_run transitions delimit attempt groups; task transitions
		// carry the task's own retry count and belong to whichever workflow attempt is open.
		const startsNewAttempt = !last || (t.type === "workflow_run" && t.attempt !== last.number);

		if (startsNewAttempt) {
			// Task transitions loaded before any run transition belong to a run transition on an older page.
			attempts.push({ number: t.type === "workflow_run" ? t.attempt : undefined, transitions: [t], indexOffset: i });
		} else {
			last.transitions.push(t);
		}
	}

	return attempts;
}

export function TimelineTab({
	transitions,
	isLoading,
	lookups,
	hasOlderTransitions,
	isLoadingOlderTransitions,
	onLoadOlderTransitions,
}: TimelineTabProps) {
	if (isLoading) return <TimelineSkeleton />;

	if (transitions.length === 0) {
		return (
			<div style={{ textAlign: "center", padding: "32px 0", color: "var(--t2)", fontSize: 13 }}>
				No transitions recorded
			</div>
		);
	}

	const attempts = groupIntoAttempts(transitions);
	const latestAttempt = attempts[attempts.length - 1];

	let lastRunTransitionId: string | undefined;
	let lastEntryWithRowsId: string | undefined;
	for (const transition of transitions) {
		if (transition.type === "workflow_run") {
			lastRunTransitionId = transition.id;
			if (lookups?.childrenByRunTransitionId.has(transition.id)) {
				lastEntryWithRowsId = transition.id;
			}
		} else {
			lastEntryWithRowsId = lastRunTransitionId;
		}
	}

	return (
		<div>
			{attempts
				.slice()
				.reverse()
				.map((attempt) => (
					<AttemptGroup
						key={attempt.number ?? "earlier"}
						attempt={attempt}
						isLatest={attempt === latestAttempt}
						lastEntryWithRowsId={lastEntryWithRowsId}
						lookups={lookups}
					/>
				))}
			{hasOlderTransitions && (
				<div style={{ display: "flex", justifyContent: "center" }}>
					<button
						type="button"
						onClick={onLoadOlderTransitions}
						disabled={isLoadingOlderTransitions}
						style={{
							...btnSecondary(),
							fontSize: 12,
							padding: "5px 12px",
							cursor: isLoadingOlderTransitions ? "not-allowed" : "pointer",
						}}
						{...secondaryHover}
					>
						{isLoadingOlderTransitions && <SpinnerIcon />}
						Show older
					</button>
				</div>
			)}
		</div>
	);
}

function AttemptGroup({
	attempt,
	isLatest,
	lastEntryWithRowsId,
	lookups,
}: {
	attempt: Attempt;
	isLatest: boolean;
	lastEntryWithRowsId: string | undefined;
	lookups?: TimelineLookups;
}) {
	const times = attempt.transitions.map((t) => t.createdAt);
	const first = Math.min(...times);
	const last = Math.max(...times);
	// A bare "06:12:06 – 06:12:41" reads as 35 seconds whether it is 35 seconds or three days,
	// so the dates appear once the attempt crosses one.
	const spansDays = !isSameDay(first, last);
	const stamp = (ts: number) => (spansDays ? `${fmtShortDate(ts)} ${fmtTime(ts)}` : fmtTime(ts));
	const timeRange = times.length > 1 ? `${stamp(first)} – ${stamp(last)}` : stamp(first);
	const entries: TimelineEntry[] = [];
	for (const entry of groupIntoEntries(attempt).reverse()) {
		if (entry.type === "run_state" && lookups?.foldedRunTransitionIds.has(entry.id)) {
			continue;
		}
		const folded = lookups?.foldedTransitionByRunTransitionId.get(entry.id);
		entries.push(folded ? { ...entry, lastAt: Math.max(entry.lastAt, folded.transition.createdAt) } : entry);
	}

	return (
		<div style={{ marginBottom: 16 }}>
			{/* Attempt header */}
			<div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
				<span style={{ ...eyebrow(isLatest ? "var(--accent-ink)" : "var(--t3)"), whiteSpace: "nowrap" }}>
					{attempt.number === undefined ? "Earlier" : `Attempt ${attempt.number}`}
				</span>
				<div style={{ flex: 1, height: 1, background: "var(--b0)" }} />
				<span
					title={times.length > 1 ? `${fmtFull(first)} – ${fmtFull(last)}` : fmtFull(first)}
					style={{ fontSize: 10, fontFamily: "var(--mono)", color: "var(--t3)", whiteSpace: "nowrap" }}
				>
					{timeRange}
				</span>
			</div>

			{/* Timeline items */}
			<div style={{ position: "relative", paddingLeft: 28 }}>
				{/* Vertical connector line */}
				<div
					style={{
						position: "absolute",
						left: 10,
						top: 0,
						bottom: 0,
						width: 1,
						background: "var(--b0)",
					}}
				/>
				{entries.map((entry, i) => {
					const newerEntry = entries[i - 1];
					return (
						<div key={entry.id}>
							{newerEntry && !isSameDay(entry.lastAt, newerEntry.firstAt) && <DaySeparator ts={entry.lastAt} />}
							{entry.type === "run_state" ? (
								<RunStateEntry
									entry={entry}
									initiallyOpen={
										entry.id === lastEntryWithRowsId ||
										entry.tasks.some((taskActivity) => taskActivity.last.taskState.status !== "completed")
									}
									lookups={lookups}
								/>
							) : (
								<TasksEntry tasks={entry.tasks} lookups={lookups} />
							)}
						</div>
					);
				})}
			</div>
		</div>
	);
}

type TimelineEntry =
	| {
			type: "run_state";
			id: string;
			transition: WorkflowRunStateTransition;
			globalIndex: number;
			tasks: TaskActivity[];
			firstAt: number;
			lastAt: number;
	  }
	| { type: "tasks"; id: string; tasks: TaskActivity[]; firstAt: number; lastAt: number };

// The server sorts each task transition right after the run transition it was recorded under.
function groupIntoEntries(attempt: Attempt): TimelineEntry[] {
	const entries: TimelineEntry[] = [];
	let taskActivityById = new Map<string, TaskActivity>();

	for (let i = 0; i < attempt.transitions.length; i++) {
		const transition = attempt.transitions[i];
		if (transition.type === "workflow_run") {
			entries.push({
				type: "run_state",
				id: transition.id,
				transition,
				globalIndex: attempt.indexOffset + i,
				tasks: [],
				firstAt: transition.createdAt,
				lastAt: transition.createdAt,
			});
			taskActivityById = new Map();
			continue;
		}

		let entry = entries[entries.length - 1];
		if (!entry) {
			entry = {
				type: "tasks",
				id: transition.id,
				tasks: [],
				firstAt: transition.createdAt,
				lastAt: transition.createdAt,
			};
			entries.push(entry);
		}
		entry.lastAt = Math.max(entry.lastAt, transition.createdAt);

		const taskActivity = taskActivityById.get(transition.taskId);
		if (taskActivity) {
			taskActivity.transitions.push(transition);
			taskActivity.last = transition;
		} else {
			const newTaskActivity = {
				taskId: transition.taskId,
				first: transition,
				last: transition,
				transitions: [transition],
			};
			taskActivityById.set(transition.taskId, newTaskActivity);
			entry.tasks.push(newTaskActivity);
		}
	}

	return entries;
}

const contextStyle: React.CSSProperties = {
	fontSize: 10,
	fontWeight: 400,
	fontStyle: "italic",
	whiteSpace: "nowrap",
};

const inlineLinkStyle: React.CSSProperties = {
	textDecoration: "none",
	borderBottom: "1px dashed currentColor",
};

const rowNameStyle: CSSProperties = {
	...inlineLinkStyle,
	fontFamily: "var(--mono)",
	fontSize: 11.5,
	fontWeight: 500,
	color: "var(--t1)",
	minWidth: 0,
	overflow: "hidden",
	textOverflow: "ellipsis",
	whiteSpace: "nowrap",
};

/** A row inside an entry's card: its glyph, its text, and an optional control at the end. */
const activityRowStyle: CSSProperties = {
	position: "relative",
	display: "flex",
	alignItems: "baseline",
	gap: 8,
	lineHeight: "18px",
};

/** The text of a task or child row. Its details wrap under the name when they don't fit beside it. */
const activityRowContentStyle: CSSProperties = {
	flex: "1 1 auto",
	minWidth: 0,
	display: "flex",
	flexWrap: "wrap",
	alignItems: "baseline",
	columnGap: 8,
};

const activityRowNameGroupStyle: CSSProperties = {
	display: "flex",
	alignItems: "baseline",
	gap: 8,
	minWidth: 0,
	maxWidth: "100%",
};

/** The details of a row stay beside the name while they get at least this much room. */
const activityRowDetailStyle: CSSProperties = {
	flex: "1 1 200px",
	minWidth: 0,
	display: "flex",
	alignItems: "baseline",
	gap: 8,
};

/** Holds a control centred on the row's first line. */
const activityRowEndStyle: CSSProperties = {
	alignSelf: "flex-start",
	display: "flex",
	alignItems: "center",
	height: 18,
	flexShrink: 0,
};

function childName(lookups: TimelineLookups | undefined, id: string): string {
	return lookups?.childWorkflowById.get(id)?.name ?? shortId(id);
}

interface ChildWake {
	glyph: string;
	label: string;
	color: string;
}

function describeChildWake(scheduledContext: ScheduledContext): ChildWake | undefined {
	if (scheduledContext.childWorkflowTimedOut) {
		return { glyph: "◷", label: "timed out", color: "var(--accent-orange)" };
	}
	if (scheduledContext.childWorkflowStatus === undefined) {
		return undefined;
	}
	const config = WORKFLOW_STATUS_CONFIG[scheduledContext.childWorkflowStatus];
	return { glyph: config.glyph, label: scheduledContext.childWorkflowStatus, color: config.color };
}

function ChildChip({ id, name, wake }: { id: string; name: string; wake: ChildWake | undefined }) {
	return (
		<Link
			to={`/runs/${id}`}
			className="child-chip"
			title={`Child run ${id}`}
			style={{
				position: "relative",
				zIndex: 1,
				display: "inline-flex",
				alignItems: "center",
				gap: 6,
				padding: "0 7px",
				lineHeight: "16px",
				verticalAlign: "top",
				maxWidth: "100%",
				border: "1px solid var(--b1)",
				borderRadius: "var(--r-chip)",
				fontFamily: "var(--mono)",
				fontSize: 11,
				color: "var(--t1)",
				textDecoration: "none",
				whiteSpace: "nowrap",
			}}
		>
			<span style={{ color: "var(--t3)", flexShrink: 0 }}>↳</span>
			<span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{name}</span>
			{wake && (
				<span style={{ color: wake.color, flexShrink: 0 }}>
					{wake.glyph} {wake.label}
				</span>
			)}
		</Link>
	);
}

function FailureCause({
	state,
	causeError,
	lookups,
	color,
}: {
	state: Extract<WorkflowRunStateTransition["state"], { status: "awaiting_retry" | "failed" }>;
	causeError: string | undefined;
	lookups: TimelineLookups | undefined;
	color: string;
}) {
	let subject: ReactNode;
	let message: string | undefined;
	switch (state.cause) {
		case "task":
			subject = (
				<>
					Task{" "}
					<span style={{ fontFamily: "var(--mono)", fontSize: 11.5 }}>
						{lookups?.taskById.get(state.taskId)?.name ?? shortId(state.taskId)}
					</span>{" "}
					failed
				</>
			);
			message = causeError;
			break;
		case "child_workflow":
			subject = (
				<>
					Child workflow{" "}
					<span style={{ fontFamily: "var(--mono)", fontSize: 11.5 }}>
						{childName(lookups, state.childWorkflowRunId)}
					</span>{" "}
					failed
				</>
			);
			message = causeError;
			break;
		case "self":
			message = state.error.message || "Unknown error";
			break;
		default:
			return state satisfies never;
	}

	return (
		<>
			<InlineBreak gap={5} />
			<span style={{ overflowWrap: "anywhere" }}>
				<RowSeparator />
				{subject && <span style={{ color: "var(--t2)" }}>{subject}</span>}
				{subject && message && <span style={{ color: "var(--t2)" }}>: </span>}
				{message && <span style={{ color }}>{message}</span>}
			</span>
		</>
	);
}

function describeTiming(timing: RunStateTiming): string[] {
	switch (timing.type) {
		case "ran":
			return [`ran ${formatDuration(timing.ranMs)}`];
		case "waited":
			return [`waited ${formatDuration(timing.waitedMs)}`];
		case "scheduled": {
			const queuedAfter = `queued after ${formatDuration(timing.queuedAfterMs)}`;
			return timing.queueMs === undefined ? [queuedAfter] : [queuedAfter, `${formatDuration(timing.queueMs)} in queue`];
		}
		case "queued":
			return [`${formatDuration(timing.queueMs)} in queue`];
		default:
			return timing satisfies never;
	}
}

/** Opens a phrase, so a line that breaks before the phrase starts with the separator. Follows an `InlineBreak`. */
function RowSeparator() {
	return <span style={{ marginRight: 5, color: "var(--t2)", fontWeight: 700 }}>·</span>;
}

/**
 * A gap between two parts of a row and a place for the line to break. The gap stays at the end of a line
 * that breaks here, so the next line starts flush with the first.
 */
function InlineBreak({ gap }: { gap: number }) {
	return (
		<>
			<span style={{ marginRight: gap }} />
			<wbr />
		</>
	);
}

function RunStateLabel({
	transition,
	globalIndex,
	wakeContext,
	lookups,
}: {
	transition: WorkflowRunStateTransition;
	globalIndex: number;
	wakeContext: ScheduledContext | undefined;
	lookups?: TimelineLookups;
}) {
	const { status } = transition.state;
	const config = WORKFLOW_STATUS_CONFIG[status];
	const color = WORKFLOW_RUN_STATUS_COLORS[status] ?? "var(--t3)";

	let reason: string | undefined;
	if (
		transition.state.status === "scheduled" ||
		transition.state.status === "queued" ||
		transition.state.status === "stalled"
	) {
		reason = transition.state.reason;
	}

	// Inline context for specific statuses
	let inlineContext: React.ReactNode = null;

	if (transition.state.status === "sleeping") {
		inlineContext = (
			<>
				<InlineBreak gap={6} />
				<span style={{ ...contextStyle, color: "var(--accent-indigo)" }}>
					{formatDuration(transition.state.durationMs)}
				</span>
			</>
		);
	} else if (transition.state.status === "awaiting_event") {
		let outcome = "";
		if (wakeContext?.eventTimedOut) {
			outcome = " (timed out)";
		} else if (wakeContext?.eventDataName) {
			outcome = " (received)";
		}
		inlineContext = (
			<>
				<InlineBreak gap={6} />
				<span style={{ ...contextStyle, color: "var(--accent-pink)" }}>
					{transition.state.eventName}
					{outcome}
				</span>
			</>
		);
	} else if (transition.state.status === "awaiting_child_workflow") {
		const childId = transition.state.childWorkflowRunId;
		inlineContext = (
			<>
				<InlineBreak gap={8} />
				<ChildChip
					id={childId}
					name={childName(lookups, childId)}
					wake={wakeContext ? describeChildWake(wakeContext) : undefined}
				/>
			</>
		);
	} else if (transition.state.status === "awaiting_retry" || transition.state.status === "failed") {
		inlineContext = (
			<FailureCause
				state={transition.state}
				causeError={lookups?.causeErrors.get(globalIndex)}
				lookups={lookups}
				color={color}
			/>
		);
	}

	return (
		<span>
			<span style={{ fontWeight: 500, color: "var(--t1)", whiteSpace: "nowrap" }}>{config?.label ?? status}</span>
			{reason && (
				<>
					<InlineBreak gap={6} />
					<span style={{ ...contextStyle, color }}>{reason}</span>
				</>
			)}
			{inlineContext}
		</span>
	);
}

function RunStateEntry({
	entry,
	initiallyOpen,
	lookups,
}: {
	entry: Extract<TimelineEntry, { type: "run_state" }>;
	initiallyOpen: boolean;
	lookups?: TimelineLookups;
}) {
	const [isOpen, setIsOpen] = useHistoryEntryOpenState(`run-state-rows:${entry.transition.id}`, initiallyOpen);
	const [isFoldedOpen, setIsFoldedOpen] = useHistoryEntryOpenState(`run-state-folded:${entry.transition.id}`, false);
	const { transition, tasks } = entry;
	const folded = lookups?.foldedTransitionByRunTransitionId.get(transition.id);
	const wakeContext = lookups?.wakeContextByRunTransitionId.get(transition.id);
	const timing = lookups?.timingByRunTransitionId.get(transition.id);
	const { status } = transition.state;
	const color = WORKFLOW_RUN_STATUS_COLORS[status] ?? "var(--t3)";
	const children = lookups?.childrenByRunTransitionId.get(transition.id) ?? [];
	const rows = orderRows(tasks, children);
	const hasRows = rows.length > 0;
	const rowCounts: string[] = [];
	if (tasks.length > 0) {
		rowCounts.push(`${tasks.length} ${tasks.length === 1 ? "task" : "tasks"}`);
	}
	if (children.length > 0) {
		rowCounts.push(`${children.length} ${children.length === 1 ? "child run" : "child runs"}`);
	}

	return (
		<div style={{ position: "relative" }}>
			<Dot color={color} isRunning={status === "running"} />
			{/* The time lines up with the first line of the label, which wraps between phrases on a narrow timeline. */}
			<div
				className={hasRows || folded ? "fold-row" : undefined}
				style={{
					position: "relative",
					padding: "7px 10px",
					borderRadius: "var(--r-chip)",
					display: "flex",
					alignItems: "baseline",
					gap: 8,
					lineHeight: "18px",
					cursor: hasRows || folded ? "pointer" : "default",
				}}
			>
				<span style={{ flex: "1 1 auto", minWidth: 0, fontSize: 12 }}>
					<RunStateLabel
						transition={transition}
						globalIndex={entry.globalIndex}
						wakeContext={wakeContext}
						lookups={lookups}
					/>
					{timing &&
						describeTiming(timing).map((part) => (
							<Fragment key={part}>
								<InlineBreak gap={5} />
								<span style={{ whiteSpace: "nowrap" }}>
									<RowSeparator />
									<span style={{ color: "var(--t3)" }}>{part}</span>
								</span>
							</Fragment>
						))}
					{hasRows && (
						<>
							<InlineBreak gap={8} />
							<button
								type="button"
								className="row-target fold-chip"
								aria-expanded={isOpen}
								onClick={() => setIsOpen(!isOpen)}
								style={{
									display: "inline-flex",
									alignItems: "center",
									gap: 3,
									border: "1px solid var(--b1)",
									borderRadius: "var(--r-chip)",
									padding: "0 5px 0 8px",
									lineHeight: "16px",
									cursor: "pointer",
									fontFamily: "inherit",
									fontSize: 11.5,
									whiteSpace: "nowrap",
								}}
							>
								{rowCounts.join(" · ")}
								<ChevronIcon open={isOpen} />
							</button>
						</>
					)}
					{folded && (
						<>
							<InlineBreak gap={8} />
							<button
								type="button"
								className={hasRows ? "fold-chip" : "row-target fold-chip"}
								aria-expanded={isFoldedOpen}
								onClick={() => setIsFoldedOpen(!isFoldedOpen)}
								style={{
									position: hasRows ? "relative" : undefined,
									zIndex: hasRows ? 1 : undefined,
									display: "inline-flex",
									alignItems: "center",
									gap: 3,
									border: "1px solid var(--b1)",
									borderRadius: "var(--r-chip)",
									padding: "0 5px 0 8px",
									lineHeight: "16px",
									cursor: "pointer",
									fontFamily: "inherit",
									fontSize: 11.5,
									whiteSpace: "nowrap",
								}}
							>
								1 more
								<ChevronIcon open={isFoldedOpen} />
							</button>
						</>
					)}
				</span>
				<span
					title={fmtFull(transition.createdAt)}
					style={{
						position: "relative",
						zIndex: 1,
						fontFamily: "var(--mono)",
						fontSize: 10,
						color: "var(--t3)",
						whiteSpace: "nowrap",
						flexShrink: 0,
					}}
				>
					{fmtTime(transition.createdAt)}
				</span>
			</div>
			{hasRows && isOpen && (
				<div style={{ ...card, overflow: "hidden", padding: "4px 0", margin: "2px 0 8px" }}>
					{rows
						.slice()
						.reverse()
						.map((row) =>
							row.type === "task" ? (
								<TaskActivityRow key={row.taskActivity.first.id} taskActivity={row.taskActivity} lookups={lookups} />
							) : (
								<ChildActivityRow key={row.child.id} child={row.child} />
							)
						)}
				</div>
			)}
			{folded && isFoldedOpen && (
				<div style={{ ...card, overflow: "hidden", padding: "4px 0", margin: "2px 0 8px" }}>
					<FoldedRunStateRow folded={folded} lookups={lookups} />
				</div>
			)}
		</div>
	);
}

function TasksEntry({ tasks, lookups }: { tasks: TaskActivity[]; lookups?: TimelineLookups }) {
	return (
		<div style={{ position: "relative", marginBottom: 6 }}>
			<Dot color="var(--t3)" isRunning={false} />
			<div style={{ ...card, overflow: "hidden", padding: "4px 0" }}>
				{tasks
					.slice()
					.reverse()
					.map((taskActivity) => (
						<TaskActivityRow key={taskActivity.first.id} taskActivity={taskActivity} lookups={lookups} />
					))}
			</div>
		</div>
	);
}

function statusLabel(status: string): string {
	return status.replace(/_/g, " ");
}

function TaskActivityRow({ taskActivity, lookups }: { taskActivity: TaskActivity; lookups?: TimelineLookups }) {
	const [isOpen, setIsOpen] = useHistoryEntryOpenState(`task-activity:${taskActivity.first.id}`, false);
	const { first, last } = taskActivity;
	const status = last.taskState.status;
	const color = TASK_STATUS_COLORS[status] ?? "var(--t3)";
	const task = lookups?.taskById.get(taskActivity.taskId);
	const attempt = status === "discarded" ? undefined : last.attempt;
	const durationMs =
		first.taskState.status === "running" && last !== first && status !== "running"
			? last.createdAt - first.createdAt
			: undefined;
	const errorMessage =
		last.taskState.status === "awaiting_retry" || last.taskState.status === "failed"
			? last.taskState.error.message
			: undefined;
	const steps = taskActivity.transitions
		.map((t) => `${statusLabel(t.taskState.status)}  ${fmtTime(t.createdAt)}`)
		.join("\n");

	const earlierAttempt =
		task !== undefined && last.attempt < task.attempts ? { number: last.attempt, state: last.taskState } : undefined;

	return (
		<div>
			{/* The status, duration and time move under the name when the row is too narrow for one line. */}
			<div title={steps} className="list-row" style={{ ...activityRowStyle, padding: "6px 14px" }}>
				<RowGlyph glyph={TASK_STATUS_GLYPHS[status]} color={color} isRunning={status === "running"} />
				<div style={activityRowContentStyle}>
					<span style={activityRowNameGroupStyle}>
						{task ? (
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
									...rowNameStyle,
								}}
							>
								{task.name}
							</button>
						) : (
							<span style={rowNameStyle}>{shortId(taskActivity.taskId)}</span>
						)}
						{attempt !== undefined && attempt > 1 && (
							<span style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--accent-orange)" }}>×{attempt}</span>
						)}
					</span>
					<span style={activityRowDetailStyle}>
						{errorMessage ? (
							<span
								title={errorMessage}
								style={{
									fontSize: 11.5,
									fontWeight: 500,
									color,
									flex: "0 1 auto",
									minWidth: 0,
									overflow: "hidden",
									textOverflow: "ellipsis",
									whiteSpace: "nowrap",
								}}
							>
								{errorMessage}
							</span>
						) : (
							<span style={{ fontSize: 11.5, fontWeight: 500, color, whiteSpace: "nowrap" }}>
								{statusLabel(status)}
							</span>
						)}
						{durationMs !== undefined && (
							<span style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--t3)", whiteSpace: "nowrap" }}>
								{formatDuration(durationMs)}
							</span>
						)}
						<span style={{ flex: 1 }} />
						<span
							title={fmtFull(first.createdAt)}
							style={{
								position: "relative",
								zIndex: 1,
								fontFamily: "var(--mono)",
								fontSize: 10,
								color: "var(--t3)",
								whiteSpace: "nowrap",
								flexShrink: 0,
							}}
						>
							{fmtTime(first.createdAt)}
						</span>
					</span>
				</div>
				{task && (
					<span style={activityRowEndStyle}>
						<ChevronIcon open={isOpen} />
					</span>
				)}
			</div>
			{task && isOpen && (
				<div style={{ padding: "2px 14px 12px 38px" }}>
					<TaskDetail
						task={task}
						color={color}
						clientCodecApplied={lookups?.clientCodecApplied ?? false}
						earlierAttempt={earlierAttempt}
						onLoaded={undefined}
					/>
				</div>
			)}
		</div>
	);
}

function FoldedRunStateRow({ folded, lookups }: { folded: FoldedRunTransition; lookups?: TimelineLookups }) {
	const { transition } = folded;
	const status = transition.state.status;
	const color = WORKFLOW_RUN_STATUS_COLORS[status] ?? "var(--t3)";

	return (
		<div style={{ ...activityRowStyle, padding: "6px 14px" }}>
			<RowGlyph glyph={WORKFLOW_STATUS_CONFIG[status].glyph} color={color} isRunning={false} />
			<span style={{ flex: "1 1 auto", minWidth: 0, fontSize: 12 }}>
				<RunStateLabel transition={transition} globalIndex={folded.index} wakeContext={undefined} lookups={lookups} />
			</span>
			<span
				title={fmtFull(transition.createdAt)}
				style={{
					fontFamily: "var(--mono)",
					fontSize: 10,
					color: "var(--t3)",
					whiteSpace: "nowrap",
					flexShrink: 0,
				}}
			>
				{fmtTime(transition.createdAt)}
			</span>
		</div>
	);
}

function ChildActivityRow({ child }: { child: ChildWorkflowRunInfo }) {
	return (
		<div className="list-row" style={{ ...activityRowStyle, padding: "6px 14px" }}>
			<RowGlyph glyph="↳" color="var(--t3)" isRunning={false} />
			<div style={activityRowContentStyle}>
				<span style={activityRowNameGroupStyle}>
					<Link to={`/runs/${child.id}`} className="row-target" title={`Child run ${child.id}`} style={rowNameStyle}>
						{child.name}
					</Link>
					<span style={{ ...chipStatus("var(--accent-purple)"), padding: "0 6px", lineHeight: "16px", fontSize: 10 }}>
						child
					</span>
				</span>
				<span style={activityRowDetailStyle}>
					<span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--t2)", whiteSpace: "nowrap" }}>started</span>
					<span style={{ flex: 1 }} />
					<span
						title={fmtFull(child.createdAt)}
						style={{
							position: "relative",
							zIndex: 1,
							fontFamily: "var(--mono)",
							fontSize: 10,
							color: "var(--t3)",
							whiteSpace: "nowrap",
							flexShrink: 0,
						}}
					>
						{fmtTime(child.createdAt)}
					</span>
				</span>
			</div>
			<span style={{ ...activityRowEndStyle, width: 12 }} />
		</div>
	);
}

function RowGlyph({ glyph, color, isRunning }: { glyph: string; color: string; isRunning: boolean }) {
	return (
		<span
			className={isRunning ? "anim-blink" : undefined}
			style={{
				width: 16,
				height: 16,
				borderRadius: "50%",
				background: tint(color),
				border: `1px solid ${edge(color)}`,
				color,
				fontSize: 8.5,
				display: "flex",
				alignItems: "center",
				justifyContent: "center",
				flexShrink: 0,
				// Centred on the first 18px line of a row that may wrap.
				alignSelf: "flex-start",
				marginTop: 1,
			}}
		>
			{glyph}
		</span>
	);
}

function ChevronIcon({ open }: { open: boolean }) {
	return (
		<svg
			width="12"
			height="12"
			viewBox="0 0 14 14"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			style={{
				flexShrink: 0,
				transition: "transform .15s",
				transform: open ? "rotate(180deg)" : "none",
				pointerEvents: "none",
			}}
		>
			<polyline points="3.5 5 7 8.5 10.5 5" />
		</svg>
	);
}

function Dot({ color, isRunning }: { color: string; isRunning: boolean }) {
	return (
		<div
			className={isRunning ? "anim-blink" : undefined}
			style={{
				position: "absolute",
				left: -21,
				top: 10,
				width: 8,
				height: 8,
				borderRadius: "50%",
				background: color,
				border: "2px solid var(--bg)",
				boxShadow: `0 0 0 1px ${edge(color)}`,
			}}
		/>
	);
}

/**
 * Marks where the timeline crosses midnight. Without it the times appear to run backwards — a row
 * at 23:59 followed by one at 00:04 — with nothing to say a day passed.
 */
function DaySeparator({ ts }: { ts: number }) {
	return (
		<div style={{ display: "flex", alignItems: "center", gap: 8, margin: "10px 0 12px", marginLeft: -18 }}>
			<div style={{ flex: 1, height: 1, background: "var(--b0)" }} />
			<span style={{ fontSize: 10, fontFamily: "var(--mono)", color: "var(--t3)", whiteSpace: "nowrap" }}>
				{fmtDay(ts)}
			</span>
			<div style={{ flex: 1, height: 1, background: "var(--b0)" }} />
		</div>
	);
}

function TimelineSkeleton() {
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
			{["a", "b", "c", "d"].map((key) => (
				<div key={key} style={{ ...card, height: 36, opacity: 0.5 }} />
			))}
		</div>
	);
}
