import type { WorkflowRunListFilters } from "@aikirun/types/api/workflow-run";
import {
	isTerminalWorkflowRunStatus,
	WORKFLOW_RUN_STATUSES,
	type WorkflowRunStatus,
} from "@aikirun/types/workflow/run";
import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigationType, useSearchParams } from "react-router-dom";

import { useWorkflowRuns, useWorkflowVersions } from "../api/hooks";
import { ShowMoreButton } from "../components/common/ShowMoreButton";
import { btnSecondary, card, cardGrid, LIST_ROWS, secondaryHover } from "../components/common/ui";
import { getActiveRunSearch, type RunSearch } from "../components/runs/active-run-search";
import { type AttributeFilterField, parseAttributeParam, toAttributeParam } from "../components/runs/attribute-filter";
import { RunRow } from "../components/runs/RunRow";
import { RunsFilterBar } from "../components/runs/RunsFilterBar";
import { useDebounce } from "../hooks/useDebounce";

const PAGE_SIZE = 25;

// The state a filter change navigates with.
const FILTER_CHANGE = "filter-change";

function parseStatusParam(param: string | null): WorkflowRunStatus | undefined {
	return WORKFLOW_RUN_STATUSES.find((status) => status === param);
}

function getSearchOfParams(searchParams: URLSearchParams): RunSearch | undefined {
	return getActiveRunSearch({
		id: searchParams.get("id") ?? "",
		hasAttribute: parseAttributeParam(searchParams.get("attribute")) !== undefined,
		scheduleId: searchParams.get("scheduleId") ?? "",
		workflowName: searchParams.get("workflow") ?? "",
		referenceId: searchParams.get("refId") ?? "",
	});
}

function toListFilters(searchParams: URLSearchParams, versionId: string | undefined): WorkflowRunListFilters {
	const status = parseStatusParam(searchParams.get("status"));
	const statusFilter = status ? { status } : {};
	const search = getSearchOfParams(searchParams);

	switch (search) {
		case "id":
			return { id: searchParams.get("id") ?? "" };
		case "attribute": {
			const field = parseAttributeParam(searchParams.get("attribute"));
			const finalStatusFilter = status && isTerminalWorkflowRunStatus(status) ? { status } : {};
			if (field?.value === undefined) return finalStatusFilter;
			return { attribute: { name: field.name, value: field.value }, ...finalStatusFilter };
		}
		case "schedule":
			return { scheduleId: searchParams.get("scheduleId") ?? "", ...statusFilter };
		case "reference":
		case "workflow": {
			if (!versionId) return statusFilter;
			const workflow = { name: searchParams.get("workflow") ?? "", source: "user" as const, versionId };
			if (search === "workflow") return { workflow, ...statusFilter };
			return { workflow: { ...workflow, referenceId: searchParams.get("refId") ?? "" } };
		}
		case undefined:
			return statusFilter;
		default:
			return search satisfies never;
	}
}

export function RunsList() {
	const [searchParams, setSearchParams] = useSearchParams();

	// Local filter state (immediate)
	const [idFilter, setIdFilter] = useState(searchParams.get("id") ?? "");
	const [referenceIdFilter, setReferenceIdFilter] = useState(searchParams.get("refId") ?? "");
	const [scheduleIdFilter, setScheduleIdFilter] = useState(searchParams.get("scheduleId") ?? "");
	const [workflowFilter, setWorkflowFilter] = useState(searchParams.get("workflow") ?? "");
	const [versionFilter, setVersionFilter] = useState(searchParams.get("version") ?? "");
	const [selectedStatus, setSelectedStatus] = useState(() => parseStatusParam(searchParams.get("status")));
	const [attributeField, setAttributeField] = useState(() => parseAttributeParam(searchParams.get("attribute")));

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
		setSelectedStatus(parseStatusParam(searchParams.get("status")));
		setAttributeField(parseAttributeParam(searchParams.get("attribute")));
		// Remounted, because the workflow field holds text of its own.
		setFilterBarKey(location.key);
	}, [searchParams, navigationType, location.key, location.state]);

	// Remember the current filtered URL so the run-detail "← Runs" link can return here with filters intact.
	useEffect(() => {
		sessionStorage.setItem("runsListSearch", searchParams.toString());
	}, [searchParams]);

	// Debounced values for API
	const debouncedId = useDebounce(idFilter, 500);
	const debouncedRefId = useDebounce(referenceIdFilter, 500);
	const debouncedScheduleId = useDebounce(scheduleIdFilter, 500);
	const debouncedAttributeField = useDebounce(attributeField, 500);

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
		// Pushed, so that Back undoes the change.
		setSearchParams(next, { state: FILTER_CHANGE });
	};

	// Typed filters reach the URL once typing pauses, so that Back undoes them in one step. Only a pause runs
	// this, so that a URL brought by Back doesn't get the typed values it took away written back.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when typing pauses, as described above
	useEffect(() => {
		updateParams({
			id: debouncedId,
			refId: debouncedRefId,
			scheduleId: debouncedScheduleId,
			attribute: debouncedAttributeField ? toAttributeParam(debouncedAttributeField) : "",
		});
	}, [debouncedId, debouncedRefId, debouncedScheduleId, debouncedAttributeField]);

	const handleWorkflowChange = (v: string) => {
		setWorkflowFilter(v);
		setVersionFilter("");
		updateParams({ workflow: v, version: "" });
	};

	const handleVersionChange = (v: string) => {
		setVersionFilter(v);
		updateParams({ version: v });
	};

	const handleStatusChange = (status: WorkflowRunStatus | undefined) => {
		setSelectedStatus(status);
		updateParams({ status: status ?? "" });
	};

	const handleAttributeSelect = (field: AttributeFilterField | undefined) => {
		if (!field) {
			setAttributeField(undefined);
			updateParams({ attribute: "" });
			return;
		}

		const status = selectedStatus && isTerminalWorkflowRunStatus(selectedStatus) ? selectedStatus : undefined;
		setAttributeField(field);
		setSelectedStatus(status);
		updateParams({ attribute: toAttributeParam(field), status: status ?? "" });
	};

	const hasFilters =
		idFilter !== "" ||
		referenceIdFilter !== "" ||
		scheduleIdFilter !== "" ||
		workflowFilter !== "" ||
		attributeField !== undefined ||
		selectedStatus !== undefined;

	// Pushed, so that Back brings the filters back; replaced when only typing not in the URL yet is cleared.
	const handleClearFilters = () => setSearchParams({}, { replace: searchParams.toString() === "" });

	// A workflow filter needs a version: the one in the URL, or else the workflow's newest.
	const workflowParam = searchParams.get("workflow") ?? "";
	const { data: workflowVersions, isLoading: isLoadingVersions } = useWorkflowVersions(workflowParam);
	const versionParam = searchParams.get("version") || workflowVersions?.versions[0]?.versionId;
	const search = getSearchOfParams(searchParams);
	const isMissingVersion = (search === "workflow" || search === "reference") && versionParam === undefined;

	// Build API request from the URL, so that the list follows Back and Forward
	const apiParams = useMemo(() => {
		const filters = toListFilters(searchParams, versionParam);
		return {
			limit: PAGE_SIZE,
			filters: Object.keys(filters).length > 0 ? filters : undefined,
			sort: { order: "desc" as const },
		};
	}, [searchParams, versionParam]);

	const { data, isLoading, error, hasNextPage, fetchNextPage, isFetchingNextPage } = useWorkflowRuns(apiParams, {
		// A workflow filter waits for its version.
		enabled: !isMissingVersion,
	});
	const runs = data?.pages.flatMap((page) => page.runs) ?? [];

	let emptyMessage = "Clear a filter, or start a workflow to see it here.";
	if (error) {
		emptyMessage = error.message;
	} else if (apiParams.filters && "attribute" in apiParams.filters) {
		emptyMessage = "An attribute has to match the whole value, including upper and lower case.";
	}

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
					attributeField={attributeField}
					onAttributeSelect={handleAttributeSelect}
					onAttributeFieldChange={setAttributeField}
					selectedStatus={selectedStatus}
					onSelectedStatusChange={handleStatusChange}
					onClearFilters={hasFilters ? handleClearFilters : undefined}
				/>
			</div>

			{/* Run list — one enclosed grid, rows separated by hairlines */}
			{(isLoading || (isMissingVersion && isLoadingVersions)) && runs.length === 0 ? (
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

			{runs.length > 0 && hasNextPage && (
				<ShowMoreButton
					label="Show older runs"
					isLoading={isFetchingNextPage}
					onClick={() => {
						fetchNextPage();
					}}
				/>
			)}
		</div>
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
