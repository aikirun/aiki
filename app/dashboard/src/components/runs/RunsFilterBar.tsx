import type { WorkflowRunStatus } from "@aikirun/types/workflow/run";
import { useState } from "react";

import { AddAttributeFilter, AttributeFields } from "./AttributeFilter";
import type { AttributeFilterField } from "./attribute-filter";
import { StatusChips } from "./StatusChips";
import { WorkflowSearchInput } from "./WorkflowSearchInput";
import { useWorkflowVersions } from "../../api/hooks";
import { card, inputFocusProps, inputStyle, selectSurface } from "../common/ui";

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
	selectedStatuses: WorkflowRunStatus[];
	onSelectedStatusesChange: (v: WorkflowRunStatus[]) => void;
	onClearFilters: (() => void) | undefined;
}

interface FilterInputProps {
	value: string;
	onChange: (v: string) => void;
	placeholder: string;
}

function FilterInput({ value, onChange, placeholder }: FilterInputProps) {
	return (
		// A 160px basis, not `flex: 1`: these fields either all share a row or all take
		// one each, rather than two sharing while the third stretches to the full width.
		<div style={{ flex: "1 1 160px", minWidth: 0 }}>
			<input
				type="text"
				value={value}
				onChange={(e) => onChange(e.target.value)}
				placeholder={placeholder}
				style={inputStyle}
				{...inputFocusProps}
			/>
		</div>
	);
}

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
	selectedStatuses,
	onSelectedStatusesChange,
	onClearFilters,
}: RunsFilterBarProps) {
	const [addedAttributeName, setAddedAttributeName] = useState<string | null>(null);
	const { data: versionsData } = useWorkflowVersions(workflowFilter);
	const hasVersions = workflowFilter && versionsData?.versions && versionsData.versions.length > 0;

	return (
		<div style={{ ...card, padding: "14px 16px", display: "flex", flexDirection: "column", gap: 10 }}>
			{/* Row 1: ID, Ref, Schedule filters */}
			<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
				<FilterInput value={idFilter} onChange={onIdFilterChange} placeholder="Run ID" />
				<FilterInput value={referenceIdFilter} onChange={onReferenceIdFilterChange} placeholder="Reference ID" />
				<FilterInput value={scheduleIdFilter} onChange={onScheduleIdFilterChange} placeholder="Schedule ID" />
			</div>

			{/* Row 2: Workflow name + optional version select, and attributes when the namespace has any */}
			<div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
				{/* A real basis so the version select drops to its own line rather than
				    squeezing the name field to a few characters. */}
				<div style={{ flex: "1 1 200px", minWidth: 0 }}>
					<WorkflowSearchInput value={workflowFilter} onChange={onWorkflowFilterChange} />
				</div>
				{hasVersions && (
					<select
						value={versionFilter}
						onChange={(e) => onVersionFilterChange(e.target.value)}
						style={{
							...inputStyle,
							...selectSurface("var(--s2)"),
							flex: "0 1 auto",
							width: "auto",
							minWidth: 0,
							cursor: "pointer",
						}}
					>
						<option value="">All versions</option>
						{versionsData.versions.map((v) => (
							<option key={v.versionId} value={v.versionId}>
								{v.versionId.slice(0, 8)}
							</option>
						))}
					</select>
				)}
				<AddAttributeFilter
					fields={attributeFields}
					onAdd={(field) => {
						setAddedAttributeName(field.name);
						onAttributeFieldsChange([...attributeFields, field]);
					}}
				/>
			</div>

			{/* Row 3: The chosen attributes */}
			{attributeFields.length > 0 && (
				<AttributeFields fields={attributeFields} addedName={addedAttributeName} onChange={onAttributeFieldsChange} />
			)}

			{/* Row 4: Status chips */}
			<StatusChips selected={selectedStatuses} onChange={onSelectedStatusesChange} onClearFilters={onClearFilters} />
		</div>
	);
}
