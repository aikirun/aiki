import type { ScheduleListRequestV1 } from "@aikirun/types/api/schedule";
import { SCHEDULE_STATUSES, type Schedule, type ScheduleStatus } from "@aikirun/types/schedule";
import type { WorkflowRunOptions } from "@aikirun/types/workflow/run";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigationType, useSearchParams } from "react-router-dom";

import { namespaceAuthedClient } from "../api/client";
import { useSchedules, useWorkflowVersions } from "../api/hooks";
import { ClearFiltersButton } from "../components/common/ClearFiltersButton";
import { ConfirmPrompt } from "../components/common/ConfirmPrompt";
import { CopyButton } from "../components/common/CopyButton";
import { DataBlock } from "../components/common/DataBlock";
import { ShowMoreButton } from "../components/common/ShowMoreButton";
import {
	btnSecondary,
	btnTinted,
	card,
	cardGrid,
	chipNeutral,
	chipStatus,
	fieldLabel,
	filterGridLayout,
	inputFocusProps,
	inputStyle,
	LIST_ROWS,
	secondaryHover,
	selectSurface,
} from "../components/common/ui";
import { WorkflowSearchInput } from "../components/runs/WorkflowSearchInput";
import { WorkflowVersionSelect } from "../components/runs/WorkflowVersionSelect";
import { SCHEDULE_STATUS_CONFIG } from "../constants/schedule-status";
import { useHistoryEntryOpenState } from "../hooks/use-history-entry-open-state";
import { useDebounce } from "../hooks/useDebounce";
import { useElementWidth } from "../hooks/useElementWidth";

const PAGE_SIZE = 25;

const selectStyle = {
	...inputStyle,
	...selectSurface("var(--s2)"),
	flex: "0 1 auto",
	width: "auto",
	minWidth: 0,
	cursor: "pointer",
};

// --- Shared styles ---

function FilterInput({
	value,
	onChange,
	placeholder,
}: {
	value: string;
	onChange: (v: string) => void;
	placeholder: string;
}) {
	return (
		<input
			type="text"
			value={value}
			onChange={(e) => onChange(e.target.value)}
			placeholder={placeholder}
			style={{ ...inputStyle, minWidth: 0 }}
			{...inputFocusProps}
		/>
	);
}

function SchedulePill({ status }: { status: ScheduleStatus }) {
	const config = SCHEDULE_STATUS_CONFIG[status];
	return (
		<span style={chipStatus(config.color)}>
			<span style={{ fontSize: 8 }}>{config.glyph}</span>
			{config.label}
		</span>
	);
}

function ActionBtn({ label, color, onClick }: { label: string; color: string; onClick: () => void }) {
	return (
		<button type="button" onClick={onClick} style={{ ...btnTinted(color), fontSize: 11.5, padding: "5px 12px" }}>
			{label}
		</button>
	);
}

function Meta({ label, value, copyable }: { label: string; value: string | number; copyable?: boolean }) {
	return (
		// A full id is one unbroken token wider than a phone's card. Bounded by the
		// row and allowed to break, it takes two lines instead of running off the edge.
		<div style={{ minWidth: 0, maxWidth: "100%" }}>
			<div style={{ ...fieldLabel(), marginBottom: 3 }}>{label}</div>
			<div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
				<span
					style={{
						fontFamily: "var(--mono)",
						fontSize: 12,
						fontWeight: 500,
						color: "var(--t0)",
						minWidth: 0,
						overflowWrap: "break-word",
					}}
				>
					{value}
				</span>
				{copyable && <CopyButton text={String(value)} />}
			</div>
		</div>
	);
}

function shortId(id: string): string {
	return id.length > 10 ? id.slice(-6) : id;
}

function fmtMs(ms: number): string {
	if (ms < 60000) return `${Math.round(ms / 1000)}s`;
	if (ms < 3600000) return `${Math.round(ms / 60000)}m`;
	return `${Math.round(ms / 3600000)}h`;
}

function fmtDelay(ms: number): string {
	if (ms < 1000) return `${ms}ms`;
	const seconds = ms / 1000;
	return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
}

function retrySummary(retry: NonNullable<WorkflowRunOptions["retry"]>): string {
	switch (retry.type) {
		case "never":
			return "never";
		case "fixed":
			return `fixed · ${retry.maxAttempts}× · ${fmtDelay(retry.delayMs)}`;
		case "exponential":
		case "jittered": {
			const parts = [retry.type, `${retry.maxAttempts}×`, `${fmtDelay(retry.baseDelayMs)} base`];
			if (retry.factor !== undefined) parts.push(`×${retry.factor}`);
			if (retry.maxDelayMs !== undefined) parts.push(`≤ ${fmtDelay(retry.maxDelayMs)}`);
			return parts.join(" · ");
		}
		default:
			return retry satisfies never;
	}
}

function fmtDate(ts: number): string {
	return new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function timeUntil(ts: number): string {
	const d = ts - Date.now();
	if (d <= 0) return "now";
	if (d < 60000) return `${Math.floor(d / 1000)}s`;
	if (d < 3600000) return `${Math.floor(d / 60000)}m`;
	return `${Math.floor(d / 3600000)}h`;
}

function timeAgo(ts: number): string {
	const d = Date.now() - ts;
	if (d < 60000) return `${Math.floor(d / 1000)}s`;
	if (d < 3600000) return `${Math.floor(d / 60000)}m`;
	if (d < 86400000) return `${Math.floor(d / 3600000)}h`;
	return `${Math.floor(d / 86400000)}d`;
}

// --- Main page ---

// The state a filter change navigates with.
const FILTER_CHANGE = "filter-change";

function parseStatusParam(param: string | null): ScheduleStatus | undefined {
	return SCHEDULE_STATUSES.find((status) => status === param);
}

export function SchedulesList() {
	const [searchParams, setSearchParams] = useSearchParams();
	const queryClient = useQueryClient();
	const [filterCardRef, filterCardWidth] = useElementWidth<HTMLDivElement>();
	const { isWide, gridStyle } = filterGridLayout(filterCardWidth);

	const [idFilter, setIdFilter] = useState(searchParams.get("id") ?? "");
	const [refIdFilter, setRefIdFilter] = useState(searchParams.get("refId") ?? "");
	const [workflowFilter, setWorkflowFilter] = useState(searchParams.get("workflow") ?? "");
	const [versionFilter, setVersionFilter] = useState(searchParams.get("version") ?? "");
	const [selectedStatus, setSelectedStatus] = useState(() => parseStatusParam(searchParams.get("status")));

	// A filter change brings the URL it made. Any other navigation, such as Back, Clear or the sidebar's
	// Schedules link, brings a URL that the filters have to follow.
	const location = useLocation();
	const navigationType = useNavigationType();
	const [workflowFieldKey, setWorkflowFieldKey] = useState(location.key);
	useEffect(() => {
		if (navigationType === "PUSH" && location.state === FILTER_CHANGE) return;
		setIdFilter(searchParams.get("id") ?? "");
		setRefIdFilter(searchParams.get("refId") ?? "");
		setWorkflowFilter(searchParams.get("workflow") ?? "");
		setVersionFilter(searchParams.get("version") ?? "");
		setSelectedStatus(parseStatusParam(searchParams.get("status")));
		// Remounted, because the workflow field holds text of its own.
		setWorkflowFieldKey(location.key);
	}, [searchParams, navigationType, location.key, location.state]);

	const debouncedId = useDebounce(idFilter, 500);
	const debouncedRefId = useDebounce(refIdFilter, 500);

	const { data: versionsData } = useWorkflowVersions(workflowFilter);

	const updateParams = (updates: Record<string, string>) => {
		const next = new URLSearchParams(searchParams);
		for (const [k, v] of Object.entries(updates)) {
			if (v) next.set(k, v);
			else next.delete(k);
		}
		if (next.toString() === searchParams.toString()) return;
		// Pushed, so that Back undoes the change.
		setSearchParams(next, { state: FILTER_CHANGE });
	};

	// Typed filters reach the URL once typing pauses, so that Back undoes them in one step. Only a pause runs
	// this, so that a URL brought by Back doesn't get the typed values it took away written back.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when typing pauses, as described above
	useEffect(() => {
		updateParams({ id: debouncedId, refId: debouncedRefId });
	}, [debouncedId, debouncedRefId]);

	const handleStatusChange = (status: ScheduleStatus | undefined) => {
		setSelectedStatus(status);
		updateParams({ status: status ?? "" });
	};

	const hasFilters = idFilter !== "" || refIdFilter !== "" || workflowFilter !== "" || selectedStatus !== undefined;

	// Pushed, so that Back brings the filters back; replaced when only typing not in the URL yet is cleared.
	const handleClearFilters = () => setSearchParams({}, { replace: searchParams.toString() === "" });

	// A workflow filter needs a version: the one in the URL, or else the workflow's newest.
	const workflowParam = searchParams.get("workflow") ?? "";
	const { data: workflowVersions, isLoading: isLoadingVersions } = useWorkflowVersions(workflowParam);
	const versionParam = searchParams.get("version") || workflowVersions?.versions[0]?.versionId;

	// Built from the URL, so that the list follows Back and Forward.
	const apiParams = useMemo(() => {
		const filters: NonNullable<ScheduleListRequestV1["filters"]> = {};
		const id = searchParams.get("id");
		const refId = searchParams.get("refId");
		const status = parseStatusParam(searchParams.get("status"));
		if (id) filters.id = id;
		if (refId) filters.referenceId = refId;
		if (status) filters.status = status;
		if (workflowParam && versionParam) {
			filters.workflow = { name: workflowParam, source: "user", versionId: versionParam };
		}

		return {
			limit: PAGE_SIZE,
			filters: Object.keys(filters).length > 0 ? filters : undefined,
		};
	}, [searchParams, workflowParam, versionParam]);

	const { data, isLoading, hasNextPage, fetchNextPage, isFetchingNextPage } = useSchedules(apiParams, {
		// A workflow filter waits for its version.
		enabled: workflowParam === "" || versionParam !== undefined,
	});
	const pages = data?.pages ?? [];
	const hasSchedules = pages.some((page) => page.schedules.length > 0);

	const handleAction = async (action: "pause" | "resume" | "deactivate", id: string) => {
		if (action === "pause") await namespaceAuthedClient.schedule.pauseV1({ id });
		else if (action === "resume") await namespaceAuthedClient.schedule.resumeV1({ id });
		else if (action === "deactivate") await namespaceAuthedClient.schedule.deactivateV1({ id });
		queryClient.invalidateQueries({ queryKey: ["schedules"] });
	};

	return (
		<div className="anim-in">
			{/* Filters */}
			<div ref={filterCardRef} style={{ ...card, padding: "14px 16px", ...gridStyle, marginBottom: 16 }}>
				<FilterInput value={idFilter} onChange={setIdFilter} placeholder="Schedule ID" />
				<div
					style={{
						gridColumn: isWide ? "span 2" : undefined,
						display: "flex",
						gap: 8,
						alignItems: "center",
						minWidth: 0,
					}}
				>
					<div style={{ flex: "1 1 0", minWidth: 0 }}>
						<WorkflowSearchInput
							key={workflowFieldKey}
							value={workflowFilter}
							onChange={(v) => {
								setWorkflowFilter(v);
								setVersionFilter("");
								updateParams({ workflow: v, version: "" });
							}}
						/>
					</div>
					<WorkflowVersionSelect
						versionIds={workflowFilter ? versionsData?.versions.map((version) => version.versionId) : undefined}
						value={versionFilter}
						onChange={(versionId) => {
							setVersionFilter(versionId);
							updateParams({ version: versionId });
						}}
					/>
				</div>
				<select
					aria-label="Status"
					value={selectedStatus ?? ""}
					onChange={(e) => handleStatusChange(SCHEDULE_STATUSES.find((status) => status === e.target.value))}
					style={{ ...selectStyle, width: "100%", fontFamily: "var(--sans)" }}
				>
					<option value="">All statuses</option>
					{SCHEDULE_STATUSES.map((status) => (
						<option key={status} value={status}>
							{SCHEDULE_STATUS_CONFIG[status].label}
						</option>
					))}
				</select>
				<div
					style={{
						gridColumn: isWide ? "span 2" : undefined,
						display: "flex",
						gap: 8,
						alignItems: "center",
						minWidth: 0,
					}}
				>
					<FilterInput value={refIdFilter} onChange={setRefIdFilter} placeholder="Reference ID" />
					<ClearFiltersButton onClear={hasFilters ? handleClearFilters : undefined} />
				</div>
			</div>

			{/* Schedule list — one enclosed grid, rows separated by hairlines */}
			{!hasSchedules && !isLoading && !isLoadingVersions ? (
				<div style={{ ...card, padding: "64px 24px", textAlign: "center" }}>
					<p style={{ margin: 0, fontSize: 17, fontWeight: 700, letterSpacing: "-0.024em", color: "var(--t0)" }}>
						No schedules match these filters
					</p>
					<p style={{ margin: "8px 0 0", fontSize: 14, lineHeight: 1.6, color: "var(--t3)" }}>
						Clear a filter, or create a schedule to see it here.
					</p>
					{hasFilters && (
						<button
							type="button"
							onClick={handleClearFilters}
							style={{ ...btnSecondary(), marginTop: 18 }}
							{...secondaryHover}
						>
							Clear filters
						</button>
					)}
				</div>
			) : (
				<div className={LIST_ROWS} style={cardGrid}>
					{(isLoading || isLoadingVersions) && !hasSchedules
						? ["a", "b", "c", "d"].map((key) => (
								<div key={key} style={{ height: 70, background: "var(--s1)" }} className="animate-pulse" />
							))
						: pages.map((page) =>
								// Indexed within its page, so that a page shown by Show more animates in from its first row.
								page.schedules.map((schedule, indexInPage) => (
									<ScheduleRow key={schedule.id} schedule={schedule} idx={indexInPage} onAction={handleAction} />
								))
							)}
				</div>
			)}

			{hasSchedules && hasNextPage && (
				<ShowMoreButton
					label="Show more schedules"
					isLoading={isFetchingNextPage}
					onClick={() => {
						fetchNextPage();
					}}
				/>
			)}
		</div>
	);
}

// --- Schedule Row ---

function ScheduleRow({
	schedule,
	idx,
	onAction,
}: {
	schedule: Schedule;
	idx: number;
	onAction: (action: "pause" | "resume" | "deactivate", id: string) => void;
}) {
	const [open, setOpen] = useHistoryEntryOpenState(`schedule-row:${schedule.id}`, false);
	const [isConfirmingDeactivate, setIsConfirmingDeactivate] = useState(false);
	const [rowRef, rowWidth] = useElementWidth<HTMLDivElement>();
	const showRef = rowWidth >= 480;
	const showOverlap = rowWidth >= 380;
	const spec = schedule.spec;
	const isCron = spec.type === "cron";
	const specLabel = spec.type === "cron" ? spec.expression : `every ${fmtMs(spec.everyMs)}`;

	const runsPath = `/?scheduleId=${schedule.id}`;

	return (
		<div ref={rowRef} className="anim-in" style={{ animationDelay: `${idx * 30}ms` }}>
			{/* Collapsed row — the workflow name is the toggle; everything else sits beside it */}
			<div
				className="list-row"
				style={{
					position: "relative",
					width: "100%",
					textAlign: "left",
					padding: "13px 18px",
				}}
			>
				<div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
					<div style={{ flex: 1, minWidth: 0 }}>
						{/* Line 1: name, version, status pill, spec badge */}
						<div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 5, flexWrap: "wrap" }}>
							<button
								type="button"
								className="row-target"
								aria-expanded={open}
								onClick={() => setOpen(!open)}
								style={{
									background: "none",
									border: "none",
									padding: 0,
									cursor: "pointer",
									fontFamily: "var(--sans)",
									fontSize: 13.5,
									fontWeight: 700,
									letterSpacing: "-0.018em",
									color: "var(--t0)",
									textAlign: "left",
								}}
							>
								{schedule.workflowName}
							</button>
							<span style={chipNeutral()}>v{schedule.workflowVersionId}</span>
							<SchedulePill status={schedule.status} />
							<span style={chipStatus(isCron ? "var(--accent-indigo)" : "var(--accent-sky)")}>{specLabel}</span>
						</div>

						{/* Line 2: short ID, ref, overlap */}
						<div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 10.5, color: "var(--t3)" }}>
							<span style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
								<span style={{ fontFamily: "var(--mono)", fontSize: 10, whiteSpace: "nowrap" }}>
									<span style={{ opacity: 0.62 }}>ID</span> {shortId(schedule.id)}
								</span>
								<CopyButton text={schedule.id} />
							</span>
							{showRef && schedule.referenceId && (
								<>
									<span style={{ fontSize: 10, color: "var(--b0)", marginLeft: -2, marginRight: 2 }}>•</span>
									<span style={{ display: "flex", alignItems: "center", gap: 2, minWidth: 0 }}>
										<span
											style={{
												fontFamily: "var(--mono)",
												fontSize: 10,
												color: "var(--t3)",
												overflow: "hidden",
												textOverflow: "ellipsis",
												whiteSpace: "nowrap",
												maxWidth: 120,
											}}
											title={schedule.referenceId}
										>
											<span style={{ opacity: 0.62 }}>REF</span> {schedule.referenceId}
										</span>
										<CopyButton text={schedule.referenceId} />
									</span>
								</>
							)}
							{showOverlap && schedule.spec.overlapPolicy && (
								<span style={{ ...chipNeutral(), fontSize: 9.5 }}>overlap {schedule.spec.overlapPolicy}</span>
							)}
						</div>
					</div>

					{/* Right side: next/last occurrence + runs link */}
					<div
						style={{
							display: "flex",
							flexDirection: "column",
							alignItems: "flex-end",
							justifyContent: "space-between",
							alignSelf: "stretch",
							flexShrink: 0,
							gap: 8,
						}}
					>
						<div style={{ textAlign: "right" }}>
							{schedule.status === "active" && schedule.nextRunAt > 0 && (
								<div style={{ fontSize: 11, fontFamily: "var(--mono)", color: "var(--accent-sky)", fontWeight: 500 }}>
									next {timeUntil(schedule.nextRunAt)}
								</div>
							)}
							{schedule.lastOccurrence && (
								<div style={{ fontSize: 10, color: "var(--t3)", marginTop: 2 }}>
									last {timeAgo(schedule.lastOccurrence)} ago
								</div>
							)}
						</div>
						<Link
							to={runsPath}
							style={{
								position: "relative",
								zIndex: 1,
								color: "var(--accent-sky)",
								fontSize: 11,
								whiteSpace: "nowrap",
								textDecoration: "none",
							}}
						>
							Runs →
						</Link>
					</div>
				</div>
			</div>

			{/* Expanded detail */}
			{open && (
				<div
					className="anim-in"
					style={{
						background: "var(--s2)",
						borderTop: "1px solid var(--b0)",
						padding: "16px 18px",
					}}
				>
					{/* Metadata row */}
					<div style={{ display: "flex", gap: 18, flexWrap: "wrap", marginBottom: 12 }}>
						<Meta label="ID" value={schedule.id} copyable />
						{schedule.referenceId && <Meta label="Reference" value={schedule.referenceId} copyable />}
						<Meta label="Type" value={schedule.spec.type} />
						{schedule.spec.type === "cron" && <Meta label="Expression" value={schedule.spec.expression} />}
						{schedule.spec.type === "cron" && schedule.spec.timezone && (
							<Meta label="Timezone" value={schedule.spec.timezone} />
						)}
						{schedule.spec.type === "interval" && <Meta label="Interval" value={fmtMs(schedule.spec.everyMs)} />}
						{schedule.spec.overlapPolicy && <Meta label="Overlap" value={schedule.spec.overlapPolicy} />}
						{schedule.workflowRunOptions?.retry && (
							<Meta label="Retry" value={retrySummary(schedule.workflowRunOptions.retry)} />
						)}
						{schedule.workflowRunOptions?.pool && <Meta label="Pool" value={schedule.workflowRunOptions.pool} />}
						{schedule.workflowRunOptions?.clientCodecPolicy && (
							<Meta label="Codec Policy" value={schedule.workflowRunOptions.clientCodecPolicy} />
						)}
						<Meta label="Created" value={fmtDate(schedule.createdAt)} />
					</div>

					{/* Input JSON */}
					{schedule.workflowRunInput != null &&
						Object.keys(schedule.workflowRunInput as Record<string, unknown>).length > 0 && (
							<div style={{ marginBottom: 14 }}>
								<DataBlock
									label="Input"
									text={JSON.stringify(schedule.workflowRunInput, null, 2)}
									encoded={schedule.clientCodecApplied || schedule.definitionInputCodecApplied}
								/>
							</div>
						)}

					{/* Action buttons */}
					{/*
					 * The state actions travel together and "View runs" sits opposite them.
					 * `space-between` rather than a margin on the last button: once the row
					 * wraps, a margin would push "View runs" to the right of its own line,
					 * out of line with the buttons above it.
					 */}
					<div
						style={{
							display: "flex",
							gap: 6,
							alignItems: "center",
							flexWrap: "wrap",
							justifyContent: "space-between",
						}}
					>
						<div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
							{schedule.status === "active" && (
								<ActionBtn label="Pause" color="var(--accent-amber)" onClick={() => onAction("pause", schedule.id)} />
							)}
							{schedule.status === "paused" && (
								<ActionBtn label="Resume" color="var(--accent-green)" onClick={() => onAction("resume", schedule.id)} />
							)}
							{schedule.status !== "inactive" && (
								<ConfirmPrompt
									isOpen={isConfirmingDeactivate}
									question="Deactivate this schedule?"
									detail="It can only be activated again from code."
									confirmLabel="Deactivate"
									onConfirm={() => {
										setIsConfirmingDeactivate(false);
										onAction("deactivate", schedule.id);
									}}
									onCancel={() => setIsConfirmingDeactivate(false)}
								>
									<ActionBtn
										label="Deactivate"
										color="var(--accent-red)"
										onClick={() => setIsConfirmingDeactivate(true)}
									/>
								</ConfirmPrompt>
							)}
						</div>
						<Link
							to={runsPath}
							style={{ ...btnTinted("var(--accent-sky)"), fontSize: 11.5, padding: "5px 12px", textDecoration: "none" }}
						>
							View runs <span style={{ fontSize: 13 }}>→</span>
						</Link>
					</div>
				</div>
			)}
		</div>
	);
}
