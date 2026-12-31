import { WORKFLOW_RUN_STATUSES, type WorkflowRunStatus } from "@aikirun/types/workflow/run";
import { useState } from "react";

import { AddAttributeFilter, AttributeFields } from "./AttributeFilter";
import type { AttributeFilterField } from "./attribute-filter";
import { WorkflowSearchInput } from "./WorkflowSearchInput";
import { WorkflowVersionSelect } from "./WorkflowVersionSelect";
import { useAttributes, useWorkflowVersions } from "../../api/hooks";
import { WORKFLOW_STATUS_CONFIG } from "../../constants/workflow-status";
import { useElementWidth } from "../../hooks/useElementWidth";
import { ClearFiltersButton } from "../common/ClearFiltersButton";
import { card, filterGridLayout, inputFocusProps, inputStyle, selectSurface } from "../common/ui";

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
	attributeFields: AttributeFilterField[];
	onAttributeFieldsChange: (v: AttributeFilterField[]) => void;
	selectedStatus: WorkflowRunStatus | undefined;
	onSelectedStatusChange: (v: WorkflowRunStatus | undefined) => void;
	onClearFilters: (() => void) | undefined;
}

interface FilterInputProps {
	value: string;
	onChange: (v: string) => void;
	placeholder: string;
}

function FilterInput({ value, onChange, placeholder }: FilterInputProps) {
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
	attributeFields,
	onAttributeFieldsChange,
	selectedStatus,
	onSelectedStatusChange,
	onClearFilters,
}: RunsFilterBarProps) {
	const [addedAttributeName, setAddedAttributeName] = useState<string | null>(null);
	const { data: versionsData } = useWorkflowVersions(workflowFilter);
	const { data: attributesData } = useAttributes();
	const hasAttributeRow = (attributesData?.attributes.length ?? 0) > 0 || attributeFields.length > 0;
	const [cardRef, cardWidth] = useElementWidth<HTMLDivElement>();
	const { isWide, gridStyle } = filterGridLayout(cardWidth);

	const clearFiltersButton = <ClearFiltersButton onClear={onClearFilters} />;
	const addAttributeFilter = (
		<AddAttributeFilter
			width={isWide ? "100%" : 130}
			fields={attributeFields}
			onAdd={(field) => {
				setAddedAttributeName(field.name);
				onAttributeFieldsChange([...attributeFields, field]);
			}}
		/>
	);
	const chosenAttributeFields = (
		<AttributeFields fields={attributeFields} addedName={addedAttributeName} onChange={onAttributeFieldsChange} />
	);

	// Clear filters ends the last row: the attribute row when there is one, the Schedule ID row otherwise.
	return (
		<div ref={cardRef} style={{ ...card, padding: "14px 16px", ...gridStyle }}>
			<FilterInput value={idFilter} onChange={onIdFilterChange} placeholder="Run ID" />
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
					<WorkflowSearchInput value={workflowFilter} onChange={onWorkflowFilterChange} />
				</div>
				<WorkflowVersionSelect
					versionIds={workflowFilter ? versionsData?.versions.map((version) => version.versionId) : undefined}
					value={versionFilter}
					onChange={onVersionFilterChange}
				/>
			</div>

			<select
				aria-label="Status"
				value={selectedStatus ?? ""}
				onChange={(e) => onSelectedStatusChange(WORKFLOW_RUN_STATUSES.find((status) => status === e.target.value))}
				style={{ ...selectStyle, width: "100%", fontFamily: "var(--sans)" }}
			>
				<option value="">All statuses</option>
				{WORKFLOW_RUN_STATUSES.map((status) => (
					<option key={status} value={status}>
						{WORKFLOW_STATUS_CONFIG[status].label}
					</option>
				))}
			</select>
			<FilterInput value={referenceIdFilter} onChange={onReferenceIdFilterChange} placeholder="Reference ID" />
			<div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
				<FilterInput value={scheduleIdFilter} onChange={onScheduleIdFilterChange} placeholder="Schedule ID" />
				{!hasAttributeRow && clearFiltersButton}
			</div>

			{hasAttributeRow && isWide && (
				<>
					{addAttributeFilter}
					<div style={{ gridColumn: "2 / span 2", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
						{chosenAttributeFields}
						{clearFiltersButton}
					</div>
				</>
			)}
			{hasAttributeRow && !isWide && (
				<div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
					{addAttributeFilter}
					{chosenAttributeFields}
					{clearFiltersButton}
				</div>
			)}
		</div>
	);
}
