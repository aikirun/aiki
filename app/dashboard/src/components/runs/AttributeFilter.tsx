import { type CSSProperties, useEffect, useRef } from "react";

import type { AttributeFilterField } from "./attribute-filter";
import { useAttributes } from "../../api/hooks";
import { disabledFieldStyle, inputFocusProps, inputStyle, selectOffStyle, selectSurface } from "../common/ui";

const selectStyle: CSSProperties = {
	...inputStyle,
	...selectSurface("var(--s2)"),
	minWidth: 0,
	cursor: "pointer",
};

interface AttributeSelectProps {
	selectedName: string | undefined;
	offReason: string | undefined;
	onSelect: (field: AttributeFilterField | undefined) => void;
}

export function AttributeSelect({ selectedName, offReason, onSelect }: AttributeSelectProps) {
	const { data } = useAttributes();
	const attributes = data?.attributes ?? [];
	const isSelectedListed = attributes.some(({ name }) => name === selectedName);

	const handleSelect = (selected: string) => {
		const attribute = attributes.find(({ name }) => name === selected);
		if (!attribute) {
			onSelect(undefined);
			return;
		}
		const { name, type } = attribute;
		onSelect({ name, type, value: type === "boolean" ? true : undefined });
	};

	return (
		<select
			aria-label="Attribute"
			value={selectedName ?? ""}
			onChange={(e) => handleSelect(e.target.value)}
			disabled={offReason !== undefined}
			title={offReason}
			style={{
				...selectStyle,
				...selectOffStyle(offReason),
				flex: "1 1 110px",
				width: "100%",
				fontFamily: "var(--sans)",
			}}
		>
			<option value="">Any attribute</option>
			{/* The URL can name an attribute that has been deleted, or one that hasn't loaded yet. */}
			{selectedName !== undefined && !isSelectedListed && <option value={selectedName}>{selectedName}</option>}
			{attributes.map(({ name, status }) => (
				<option key={name} value={name}>
					{status === "inactive" ? `${name} (inactive)` : name}
				</option>
			))}
		</select>
	);
}

interface AttributeValueInputProps {
	field: AttributeFilterField;
	offReason: string | undefined;
	focusOnMount: boolean;
	onChange: (field: AttributeFilterField) => void;
}

export function AttributeValueInput({ field, offReason, focusOnMount, onChange }: AttributeValueInputProps) {
	const { name, type, value } = field;
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (focusOnMount) inputRef.current?.focus();
	}, [focusOnMount]);

	if (type === "boolean") {
		return (
			<select
				aria-label={`Value of ${name}`}
				value={String(value)}
				onChange={(e) => onChange({ ...field, value: e.target.value === "true" })}
				disabled={offReason !== undefined}
				title={offReason}
				style={{ ...selectStyle, ...selectOffStyle(offReason), flex: "1 1 110px" }}
			>
				<option value="true">true</option>
				<option value="false">false</option>
			</select>
		);
	}

	return (
		<input
			ref={inputRef}
			type="text"
			aria-label={`Value of ${name}`}
			value={value === undefined ? "" : String(value)}
			onChange={(e) => onChange({ ...field, value: e.target.value || undefined })}
			placeholder={value === "" ? "Empty text" : "Exact value"}
			disabled={offReason !== undefined}
			title={offReason}
			style={{
				...inputStyle,
				...(offReason ? disabledFieldStyle : {}),
				flex: "1 1 110px",
				minWidth: 0,
				textOverflow: "ellipsis",
			}}
			{...inputFocusProps}
		/>
	);
}
