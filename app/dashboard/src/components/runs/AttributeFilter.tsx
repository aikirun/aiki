import type { AttributeValue } from "@aikirun/types/attribute";
import { type CSSProperties, useEffect, useRef } from "react";

import type { AttributeFilterField } from "./attribute-filter";
import { useAttributes } from "../../api/hooks";
import { CloseIcon } from "../common/Icons";
import { inputFocusProps, inputStyle, selectSurface } from "../common/ui";

interface AddAttributeFilterProps {
	fields: AttributeFilterField[];
	onAdd: (field: AttributeFilterField) => void;
	/** The select's width: its column's in a three-column filter card, its own otherwise. */
	width: CSSProperties["width"];
}

export function AddAttributeFilter({ fields, onAdd, width }: AddAttributeFilterProps) {
	const { data } = useAttributes();
	const usedNames = new Set(fields.map(({ name }) => name));
	const available = data?.attributes.filter(({ name }) => !usedNames.has(name)) ?? [];

	if (!data || data.attributes.length === 0) return null;
	// Kept in place when every attribute is already a filter, so that the fields after it don't move.
	const isExhausted = available.length === 0;

	const handleSelect = (name: string) => {
		const definition = available.find((attribute) => attribute.name === name);
		if (!definition) return;
		const { type } = definition;
		onAdd({ name, type, value: type === "boolean" ? true : undefined, isOff: false });
	};

	return (
		<select
			aria-label="Add an attribute filter"
			value=""
			disabled={isExhausted}
			title={isExhausted ? "Every attribute is already a filter" : undefined}
			onChange={(e) => handleSelect(e.target.value)}
			style={{
				...inputStyle,
				...selectSurface("var(--s2)", isExhausted),
				flex: "0 0 auto",
				width,
				fontFamily: "var(--sans)",
				color: isExhausted ? "var(--t4)" : "var(--t2)",
				cursor: isExhausted ? "default" : "pointer",
			}}
		>
			<option value="">+ Attribute</option>
			{available.map(({ name, status }) => (
				<option key={name} value={name}>
					{status === "inactive" ? `${name} (inactive)` : name}
				</option>
			))}
		</select>
	);
}

interface AttributeFieldsProps {
	fields: AttributeFilterField[];
	addedName: string | null;
	onChange: (fields: AttributeFilterField[]) => void;
}

export function AttributeFields({ fields, addedName, onChange }: AttributeFieldsProps) {
	return (
		<>
			{fields.map((field) => (
				<AttributeField
					key={field.name}
					field={field}
					focusOnMount={field.name === addedName}
					onChange={(changed) => onChange(fields.map((other) => (other.name === field.name ? changed : other)))}
					onRemove={() => onChange(fields.filter(({ name }) => name !== field.name))}
				/>
			))}
		</>
	);
}

interface AttributeFieldProps {
	field: AttributeFilterField;
	focusOnMount: boolean;
	onChange: (field: AttributeFilterField) => void;
	onRemove: () => void;
}

function AttributeField({ field, focusOnMount, onChange, onRemove }: AttributeFieldProps) {
	const { name, type, value, isOff } = field;
	const offStyle: CSSProperties = isOff ? { color: "var(--t3)", textDecoration: "line-through" } : {};

	// Someone who edits a field that is off wants to see what the new value finds.
	const handleValueChange = (newValue: AttributeValue | undefined) => {
		onChange({ ...field, value: newValue, isOff: false });
	};

	return (
		<div
			style={{
				...inputStyle,
				display: "flex",
				alignItems: "center",
				gap: 8,
				padding: "0 7px 0 11px",
				flex: type === "string" ? "1 1 220px" : "0 1 auto",
				width: "auto",
				minWidth: 0,
				maxWidth: 320,
			}}
			{...inputFocusProps}
		>
			<label
				title={`Turn the ${name} filter ${isOff ? "on" : "off"}`}
				style={{
					display: "flex",
					alignItems: "center",
					gap: 7,
					flexShrink: 0,
					maxWidth: "50%",
					color: "var(--t3)",
					cursor: "pointer",
				}}
			>
				<input
					type="checkbox"
					aria-label={`Use the ${name} filter`}
					checked={!isOff}
					onChange={(e) => onChange({ ...field, isOff: !e.target.checked })}
					style={{
						flexShrink: 0,
						width: 12,
						height: 12,
						margin: 0,
						accentColor: "var(--accent)",
						opacity: isOff ? 0.5 : 1,
						cursor: "pointer",
					}}
				/>
				<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
			</label>
			{type === "string" ? (
				<StringValue
					name={name}
					value={value}
					focusOnMount={focusOnMount}
					style={offStyle}
					onChange={handleValueChange}
				/>
			) : (
				<select
					aria-label={name}
					value={String(value)}
					onChange={(e) => handleValueChange(e.target.value === "true")}
					style={{ ...valueStyle, ...selectSurface("transparent"), cursor: "pointer", ...offStyle }}
				>
					<option value="true">true</option>
					<option value="false">false</option>
				</select>
			)}
			<button
				type="button"
				onClick={onRemove}
				aria-label={`Remove the ${name} filter`}
				title="Remove"
				style={{
					display: "flex",
					flexShrink: 0,
					padding: 4,
					background: "none",
					border: "none",
					color: "var(--t3)",
					cursor: "pointer",
				}}
			>
				<CloseIcon className="w-3 h-3" />
			</button>
		</div>
	);
}

const valueStyle = {
	...inputStyle,
	background: "none",
	border: "none",
	borderRadius: 0,
	padding: "8px 0",
	minWidth: 0,
};

interface StringValueProps {
	name: string;
	value: AttributeValue | undefined;
	focusOnMount: boolean;
	style: CSSProperties;
	onChange: (value: string | undefined) => void;
}

function StringValue({ name, value, focusOnMount, style, onChange }: StringValueProps) {
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (focusOnMount) inputRef.current?.focus();
	}, [focusOnMount]);

	return (
		<input
			ref={inputRef}
			type="text"
			aria-label={name}
			value={value === undefined ? "" : String(value)}
			onChange={(e) => onChange(e.target.value || undefined)}
			placeholder={value === "" ? "Empty text" : "Exact value"}
			style={{ ...valueStyle, textOverflow: "ellipsis", ...style }}
		/>
	);
}
