import type { WorkflowRunStatus } from "@aikirun/types/workflow/run";
import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigationType, useSearchParams } from "react-router-dom";

import { useWorkflowRuns } from "../api/hooks";
import { btnSecondary, card, cardGrid, LIST_ROWS, secondaryHover } from "../components/common/ui";
import { parseAttributeParams, toAttributeEntries, toAttributeParams } from "../components/runs/attribute-filter";
import { RunRow } from "../components/runs/RunRow";
import { RunsFilterBar } from "../components/runs/RunsFilterBar";
import { useDebounce } from "../hooks/useDebounce";

const PAGE_SIZE = 25;

// The state a filter change navigates with.
const FILTER_CHANGE = "filter-change";

function parseStatusParam(param: string | null): WorkflowRunStatus[] {
	return param ? (param.split(",") as WorkflowRunStatus[]) : [];
}

export function RunsList() {
	const [searchParams, setSearchParams] = useSearchParams();

	// Local filter state (immediate)
	const [idFilter, setIdFilter] = useState(searchParams.get("id") ?? "");
	const [referenceIdFilter, setReferenceIdFilter] = useState(searchParams.get("refId") ?? "");
	const [scheduleIdFilter, setScheduleIdFilter] = useState(searchParams.get("scheduleId") ?? "");
	const [workflowFilter, setWorkflowFilter] = useState(searchParams.get("workflow") ?? "");
	const [versionFilter, setVersionFilter] = useState(searchParams.get("version") ?? "");
	const [selectedStatuses, setSelectedStatuses] = useState(() => parseStatusParam(searchParams.get("status")));
	const [attributeFields, setAttributeFields] = useState(() => parseAttributeParams(searchParams));

	// A filter change brings the URL it made. Any other navigation, such as Back, Clear or the sidebar's Runs link,
	// brings a URL that the filters have to follow.
	const location = useLocation();
	const navigationType = useNavigationType();
	const [filterBarKey, setFilterBarKey] = useState(location.key);
	useEffect(() => {
		if (navigationType === "PUSH" && location.state === FILTER_CHANGE) return;
		setIdFilter(searchParams.get("id") ?? "");
		setReferenceIdFilter(searchParams.get("refId") ?? "");
		setScheduleIdFilter(searchParams.get("scheduleId") ?? "");
		setWorkflowFilter(searchParams.get("workflow") ?? "");
		setVersionFilter(searchParams.get("version") ?? "");
		setSelectedStatuses(parseStatusParam(searchParams.get("status")));
		setAttributeFields((fields) => {
			const { attributes, attributesOff } = toAttributeParams(fields);
			const isUnchanged =
				attributes === searchParams.get("attributes") && attributesOff === (searchParams.get("attributesOff") ?? "");
			// Kept when unchanged, so that turning a page keeps a field with no value yet.
			return isUnchanged ? fields : parseAttributeParams(searchParams);
		});
		// Remounted, because the workflow field holds text of its own.
		setFilterBarKey(location.key);
	}, [searchParams, navigationType, location.key, location.state]);

	const page = Number(searchParams.get("page") ?? "0");

	// Remember the current filtered URL so the run-detail "← Runs" link can return here with filters intact.
	useEffect(() => {
		sessionStorage.setItem("runsListSearch", searchParams.toString());
	}, [searchParams]);

	// Debounced values for API
	const debouncedId = useDebounce(idFilter, 500);
	const debouncedRefId = useDebounce(referenceIdFilter, 500);
	const debouncedScheduleId = useDebounce(scheduleIdFilter, 500);
	const debouncedAttributeFields = useDebounce(attributeFields, 500);

	// Sync to URL
	const updateParams = (updates: Record<string, string>) => {
		const next = new URLSearchParams(searchParams);
		for (const [k, v] of Object.entries(updates)) {
			if (v) {
				next.set(k, v);
			} else {
				next.delete(k);
			}
		}
		if (next.toString() === searchParams.toString()) return;
		next.delete("page"); // Reset page on filter change
		// Pushed, so that Back undoes the change.
		setSearchParams(next, { state: FILTER_CHANGE });
	};

	// Typed filters reach the URL once typing pauses, so that Back undoes them in one step. Only a pause runs
	// this, so that a URL brought by Back doesn't get the typed values it took away written back.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when typing pauses, as described above
	useEffect(() => {
		const { attributes, attributesOff } = toAttributeParams(debouncedAttributeFields);
		updateParams({
			id: debouncedId,
			refId: debouncedRefId,
			scheduleId: debouncedScheduleId,
			attributes,
			attributesOff,
		});
	}, [debouncedId, debouncedRefId, debouncedScheduleId, debouncedAttributeFields]);

	const handleWorkflowChange = (v: string) => {
		setWorkflowFilter(v);
		setVersionFilter("");
		updateParams({ workflow: v, version: "" });
	};

	const handleVersionChange = (v: string) => {
		setVersionFilter(v);
		updateParams({ version: v });
	};

	const handleStatusChange = (statuses: WorkflowRunStatus[]) => {
		setSelectedStatuses(statuses);
		updateParams({ status: statuses.join(",") });
	};

	const hasFilters =
		idFilter !== "" ||
		referenceIdFilter !== "" ||
		scheduleIdFilter !== "" ||
		workflowFilter !== "" ||
		attributeFields.length > 0 ||
		selectedStatuses.length > 0;

	// Pushed, so that Back brings the filters back; replaced when only typing not in the URL yet is cleared.
	const handleClearFilters = () => setSearchParams({}, { replace: searchParams.toString() === "" });

	// Build API request from the URL, so that the list follows Back and Forward
	const apiParams = useMemo(() => {
		const filters: Record<string, unknown> = {};

		const id = searchParams.get("id");
		const scheduleId = searchParams.get("scheduleId");
		const statuses = parseStatusParam(searchParams.get("status"));
		if (id) filters.id = id;
		if (scheduleId) filters.scheduleId = scheduleId;
		if (statuses.length > 0) filters.status = statuses;

		const attributes = toAttributeEntries(parseAttributeParams(searchParams));
		if (attributes.length > 0) filters.attributes = attributes;

		const workflow = searchParams.get("workflow");
		if (workflow) {
			const wf: Record<string, string> = { name: workflow, source: "user" };
			const version = searchParams.get("version");
			const refId = searchParams.get("refId");
			if (version) wf.versionId = version;
			if (refId) wf.referenceId = refId;
			filters.workflow = wf;
		}

		return {
			limit: PAGE_SIZE,
			offset: page * PAGE_SIZE,
			filters: Object.keys(filters).length > 0 ? filters : undefined,
			sort: { order: "desc" as const },
		};
	}, [searchParams, page]);

	const { data, isLoading, error } = useWorkflowRuns(apiParams);
	const runs = data?.runs ?? [];
	const total = data?.total ?? 0;
	const totalPages = Math.ceil(total / PAGE_SIZE);

	let emptyMessage = "Clear a filter, or start a workflow to see it here.";
	if (error) {
		emptyMessage = error.message;
	} else if (apiParams.filters?.attributes) {
		emptyMessage = "An attribute has to match the whole value, including upper and lower case.";
	}

	const setPage = (p: number) => {
		setSearchParams((prev) => {
			const next = new URLSearchParams(prev);
			if (p === 0) {
				next.delete("page");
			} else {
				next.set("page", String(p));
			}
			return next;
		});
	};

	return (
		<div>
			<div style={{ marginBottom: 16 }}>
				<RunsFilterBar
					key={filterBarKey}
					idFilter={idFilter}
					onIdFilterChange={setIdFilter}
					referenceIdFilter={referenceIdFilter}
					onReferenceIdFilterChange={setReferenceIdFilter}
					scheduleIdFilter={scheduleIdFilter}
					onScheduleIdFilterChange={setScheduleIdFilter}
					workflowFilter={workflowFilter}
					onWorkflowFilterChange={handleWorkflowChange}
					versionFilter={versionFilter}
					onVersionFilterChange={handleVersionChange}
					attributeFields={attributeFields}
					onAttributeFieldsChange={setAttributeFields}
					selectedStatuses={selectedStatuses}
					onSelectedStatusesChange={handleStatusChange}
					onClearFilters={hasFilters ? handleClearFilters : undefined}
				/>
			</div>

			{/* Run list — one enclosed grid, rows separated by hairlines */}
			{isLoading && runs.length === 0 ? (
				<RunListSkeleton />
			) : runs.length === 0 ? (
				<div style={{ ...card, padding: "64px 24px", textAlign: "center" }}>
					<p
						style={{
							margin: 0,
							fontSize: 17,
							fontWeight: 700,
							letterSpacing: "-0.024em",
							color: "var(--t0)",
						}}
					>
						{error ? "Could not load runs" : "No runs match these filters"}
					</p>
					<p
						style={{ margin: "8px 0 0", fontSize: 14, lineHeight: 1.6, color: "var(--t3)", overflowWrap: "break-word" }}
					>
						{emptyMessage}
					</p>
					{hasFilters && !error && (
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
					{runs.map((run) => (
						<RunRow key={run.id} run={run} />
					))}
				</div>
			)}

			{/* Pagination */}
			{totalPages > 1 && (
				<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 16 }}>
					<span style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--t3)" }}>
						{page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {total}
					</span>
					<div style={{ display: "flex", gap: 6 }}>
						<PageButton label="Prev" disabled={page === 0} onClick={() => setPage(page - 1)} />
						<PageButton label="Next" disabled={page >= totalPages - 1} onClick={() => setPage(page + 1)} />
					</div>
				</div>
			)}
		</div>
	);
}

function PageButton({ label, disabled, onClick }: { label: string; disabled: boolean; onClick: () => void }) {
	return (
		<button
			type="button"
			disabled={disabled}
			onClick={onClick}
			style={{
				...btnSecondary(),
				fontSize: 12,
				padding: "5px 12px",
				opacity: disabled ? 0.35 : 1,
				cursor: disabled ? "not-allowed" : "pointer",
			}}
			{...(disabled ? {} : secondaryHover)}
		>
			{label}
		</button>
	);
}

function RunListSkeleton() {
	return (
		<div className={LIST_ROWS} style={cardGrid}>
			{["a", "b", "c", "d", "e", "f", "g", "h"].map((key) => (
				<div key={key} style={{ height: 62, backgroundColor: "var(--s1)" }}>
					<div style={{ height: "100%", background: "var(--s2)", opacity: 0.5 }} className="animate-pulse" />
				</div>
			))}
		</div>
	);
}
