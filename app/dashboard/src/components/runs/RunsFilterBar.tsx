import {
	isTerminalWorkflowRunStatus,
	WORKFLOW_RUN_STATUSES,
	type WorkflowRunStatus,
} from "@aikirun/types/workflow/run";
import { useState } from "react";

import { AttributeSelect, AttributeValueInput } from "./AttributeFilter";
import { getActiveRunSearch, type RunSearch } from "./active-run-search";
import type { AttributeFilterField } from "./attribute-filter";
import { WorkflowSearchInput } from "./WorkflowSearchInput";
import { WorkflowVersionSelect } from "./WorkflowVersionSelect";
import { useAttributes, useWorkflowVersions } from "../../api/hooks";
import { WORKFLOW_STATUS_CONFIG } from "../../constants/workflow-status";
import { useElementWidth } from "../../hooks/useElementWidth";
import { ClearFiltersButton } from "../common/ClearFiltersButton";
import {
	card,
	disabledFieldStyle,
	filterGridLayout,
	inputFocusProps,
	inputStyle,
	selectOffStyle,
	selectSurface,
} from "../common/ui";

interface RunsFilterBarProps {
	idFilter: string;
	onIdFilterChange: (v: string) => void;
	referenceIdFilter: string;
	onReferenceIdFilterChange: (v: string) => void;
	scheduleIdFilter: string;
	onScheduleIdFilterChange: (v: string) => void;
	workflowFilter: string;
	onWorkflowFilterChange: (v: string) => void;
	versionFilter: string;
	onVersionFilterChange: (v: string) => void;
	attributeField: AttributeFilterField | undefined;
	onAttributeSelect: (v: AttributeFilterField | undefined) => void;
	onAttributeFieldChange: (v: AttributeFilterField) => void;
	selectedStatus: WorkflowRunStatus | undefined;
	onSelectedStatusChange: (v: WorkflowRunStatus | undefined) => void;
	onClearFilters: (() => void) | undefined;
}

const SEARCH_LABELS: Record<RunSearch, string> = {
	id: "a run ID",
	attribute: "an attribute",
	schedule: "a schedule ID",
	reference: "a reference ID",
	workflow: "a workflow",
};

interface FilterInputProps {
	value: string;
	onChange: (v: string) => void;
	placeholder: string;
	offReason: string | undefined;
}

function FilterInput({ value, onChange, placeholder, offReason }: FilterInputProps) {
	return (
		<input
			type="text"
			value={value}
			onChange={(e) => onChange(e.target.value)}
			placeholder={placeholder}
			disabled={offReason !== undefined}
			title={offReason}
			style={{ ...inputStyle, minWidth: 0, ...(offReason ? disabledFieldStyle : {}) }}
			{...inputFocusProps}
		/>
	);
}

const selectStyle = {
	...inputStyle,
	...selectSurface("var(--s2)"),
	flex: "0 1 auto",
	width: "auto",
	minWidth: 0,
	cursor: "pointer",
};

export function RunsFilterBar({
	idFilter,
	onIdFilterChange,
	referenceIdFilter,
	onReferenceIdFilterChange,
	scheduleIdFilter,
	onScheduleIdFilterChange,
	workflowFilter,
	onWorkflowFilterChange,
	versionFilter,
	onVersionFilterChange,
	attributeField,
	onAttributeSelect,
	onAttributeFieldChange,
	selectedStatus,
	onSelectedStatusChange,
	onClearFilters,
}: RunsFilterBarProps) {
	const [pickedAttributeName, setPickedAttributeName] = useState<string>();
	const { data: versionsData } = useWorkflowVersions(workflowFilter);
	const { data: attributesData } = useAttributes();
	const hasAttribute = attributeField !== undefined;
	const search = getActiveRunSearch({
		id: idFilter,
		hasAttribute,
		scheduleId: scheduleIdFilter,
		workflowName: workflowFilter,
		referenceId: referenceIdFilter,
	});
	const offReason = search && `This filter can't be combined with ${SEARCH_LABELS[search]}`;
	const attributeOffReason = search === "id" ? offReason : undefined;
	const scheduleOffReason = search === "id" || search === "attribute" ? offReason : undefined;
	const workflowOffReason = search === "schedule" ? offReason : scheduleOffReason;
	const referenceOffReason = workflowOffReason ?? (workflowFilter ? undefined : "Choose a workflow first");
	const statusOffReason = search === "id" || search === "reference" ? offReason : undefined;
	const hasAttributeRow = (attributesData?.attributes.length ?? 0) > 0 || hasAttribute;
	const statuses = hasAttribute ? WORKFLOW_RUN_STATUSES.filter(isTerminalWorkflowRunStatus) : WORKFLOW_RUN_STATUSES;
	const [cardRef, cardWidth] = useElementWidth<HTMLDivElement>();
	const { isWide, gridStyle } = filterGridLayout(cardWidth);

	const clearFiltersButton = <ClearFiltersButton onClear={onClearFilters} />;
	const attributeSelect = (
		<AttributeSelect
			selectedName={attributeField?.name}
			offReason={attributeOffReason}
			onSelect={(field) => {
				setPickedAttributeName(field?.name);
				onAttributeSelect(field);
			}}
		/>
	);
	const attributeValueInput = attributeField && (
		<AttributeValueInput
			key={attributeField.name}
			field={attributeField}
			offReason={attributeOffReason}
			focusOnMount={attributeField.name === pickedAttributeName}
			onChange={onAttributeFieldChange}
		/>
	);

	// Clear filters ends the last row: the attribute row when there is one, the Schedule ID row otherwise.
	return (
		<div ref={cardRef} style={{ ...card, padding: "14px 16px", ...gridStyle }}>
			<FilterInput value={idFilter} onChange={onIdFilterChange} placeholder="Run ID" offReason={undefined} />
			<div
				style={{
					gridColumn: isWide ? "span 2" : undefined,
					display: "flex",
					alignItems: "center",
					gap: 8,
					minWidth: 0,
				}}
			>
				<div style={{ flex: "1 1 0", minWidth: 0 }}>
					{workflowOffReason ? (
						<FilterInput
							value={workflowFilter}
							onChange={onWorkflowFilterChange}
							placeholder="Workflow name"
							offReason={workflowOffReason}
						/>
					) : (
						<WorkflowSearchInput value={workflowFilter} onChange={onWorkflowFilterChange} />
					)}
				</div>
				<WorkflowVersionSelect
					versionIds={workflowFilter ? versionsData?.versions.map((version) => version.versionId) : undefined}
					value={versionFilter}
					offReason={workflowOffReason}
					onChange={onVersionFilterChange}
				/>
			</div>

			<select
				aria-label="Status"
				value={selectedStatus ?? ""}
				onChange={(e) => onSelectedStatusChange(WORKFLOW_RUN_STATUSES.find((status) => status === e.target.value))}
				disabled={statusOffReason !== undefined}
				title={statusOffReason}
				style={{ ...selectStyle, ...selectOffStyle(statusOffReason), width: "100%", fontFamily: "var(--sans)" }}
			>
				<option value="">All statuses</option>
				{statuses.map((status) => (
					<option key={status} value={status}>
						{WORKFLOW_STATUS_CONFIG[status].label}
					</option>
				))}
			</select>
			<FilterInput
				value={referenceIdFilter}
				onChange={onReferenceIdFilterChange}
				placeholder="Reference ID"
				offReason={referenceOffReason}
			/>
			<div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
				<FilterInput
					value={scheduleIdFilter}
					onChange={onScheduleIdFilterChange}
					placeholder="Schedule ID"
					offReason={scheduleOffReason}
				/>
				{!hasAttributeRow && clearFiltersButton}
			</div>

			{hasAttributeRow && isWide && (
				<>
					{attributeSelect}
					{attributeValueInput}
					<div style={{ gridColumn: 3, display: "flex" }}>{clearFiltersButton}</div>
				</>
			)}
			{hasAttributeRow && !isWide && (
				<div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
					{attributeSelect}
					{attributeValueInput}
					{clearFiltersButton}
				</div>
			)}
		</div>
	);
}
