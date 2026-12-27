import type { Attribute, AttributeDefinition, AttributeValue } from "@aikirun/types/attribute";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type RefObject, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { namespaceAuthedClient } from "../../api/client";
import { useAttributes, useWorkflowRunAttributes } from "../../api/hooks";
import { CopyButton } from "../common/CopyButton";
import { PencilIcon, SearchIcon } from "../common/Icons";
import { PopoverCard } from "../common/PopoverCard";
import {
	btnPrimary,
	btnSecondary,
	chipNeutral,
	fieldLabel,
	inputFocusProps,
	inputStyle,
	selectSurface,
} from "../common/ui";
import { toAttributesParam } from "../runs/attribute-filter";

interface RunAttributesProps {
	runId: string;
	refetchInterval: number | false;
}

export function RunAttributes({ runId, refetchInterval }: RunAttributesProps) {
	const { data: runAttributesData } = useWorkflowRunAttributes(runId, { refetchInterval });
	const { data: definitionsData } = useAttributes();

	if (!runAttributesData || !definitionsData) return null;

	const { attributes } = runAttributesData;
	const activeDefinitions = definitionsData.attributes.filter(({ status }) => status === "active");
	const activeNames = new Set(activeDefinitions.map(({ name }) => name));
	const runNames = new Set(attributes.map(({ name }) => name));
	const available = activeDefinitions.filter(({ name }) => !runNames.has(name));

	if (attributes.length === 0 && available.length === 0) return null;

	return (
		<div style={{ marginTop: 14 }}>
			<div style={{ ...fieldLabel(), marginBottom: 6 }}>Attributes</div>
			<div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
				{attributes.map((attribute) => (
					<AttributeChip
						key={attribute.name}
						runId={runId}
						attribute={attribute}
						isInactive={!activeNames.has(attribute.name)}
					/>
				))}
				{available.length > 0 && <AddAttribute runId={runId} available={available} />}
			</div>
		</div>
	);
}

const CHIP_HEIGHT_PX = 28;

interface AttributeChipProps {
	runId: string;
	attribute: Attribute;
	isInactive: boolean;
}

function AttributeChip({ runId, attribute, isInactive }: AttributeChipProps) {
	const { name, value } = attribute;
	const [isOpen, setIsOpen] = useState(false);
	const triggerRef = useRef<HTMLSpanElement>(null);
	const editButtonRef = useRef<HTMLButtonElement>(null);

	return (
		<>
			<span ref={triggerRef} style={{ display: "contents" }}>
				<span
					style={{
						...chipNeutral(),
						boxSizing: "border-box",
						height: CHIP_HEIGHT_PX,
						maxWidth: "100%",
						padding: "0 0 0 9px",
						gap: 0,
						fontSize: 11,
						borderColor: isOpen ? "var(--accent-tint-border)" : "transparent",
					}}
				>
					<Link
						to={{
							pathname: "/",
							search: new URLSearchParams({ attributes: toAttributesParam([attribute]) }).toString(),
						}}
						title={`Find runs with ${name} = ${value}`}
						style={{
							display: "inline-flex",
							alignItems: "center",
							gap: 6,
							minWidth: 0,
							paddingRight: 8,
							color: "var(--accent-ink)",
							textDecoration: "none",
							textUnderlineOffset: 3,
						}}
						onMouseEnter={(e) => {
							e.currentTarget.style.textDecoration = "underline";
						}}
						onMouseLeave={(e) => {
							e.currentTarget.style.textDecoration = "none";
						}}
					>
						<SearchIcon className="w-3 h-3 flex-shrink-0" />
						<span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
							{name} = {value === "" ? '""' : String(value)}
						</span>
					</Link>
					<button
						ref={editButtonRef}
						type="button"
						onClick={() => setIsOpen(!isOpen)}
						aria-label={`Edit ${name}`}
						aria-expanded={isOpen}
						title="Edit"
						style={{
							display: "flex",
							alignItems: "center",
							alignSelf: "stretch",
							flexShrink: 0,
							padding: "0 8px",
							background: "none",
							border: "none",
							borderLeft: "1px solid var(--b1)",
							color: "var(--t2)",
							cursor: "pointer",
						}}
					>
						<PencilIcon className="w-3 h-3" />
					</button>
				</span>
			</span>
			{isOpen && (
				<AttributeCard
					runId={runId}
					attribute={attribute}
					mode={isInactive ? "inactive" : "edit"}
					triggerRef={triggerRef}
					onClose={() => {
						setIsOpen(false);
						editButtonRef.current?.focus({ preventScroll: true });
					}}
				/>
			)}
		</>
	);
}

function AddAttribute({ runId, available }: { runId: string; available: AttributeDefinition[] }) {
	const [added, setAdded] = useState<Attribute | null>(null);
	const triggerRef = useRef<HTMLSpanElement>(null);

	const handleSelect = (name: string) => {
		const definition = available.find((attribute) => attribute.name === name);
		if (!definition) return;
		setAdded(
			definition.type === "boolean" ? { name, type: "boolean", value: true } : { name, type: "string", value: "" }
		);
	};

	return (
		<>
			<span ref={triggerRef} style={{ display: "contents" }}>
				<select
					aria-label="Add an attribute"
					value=""
					onChange={(e) => handleSelect(e.target.value)}
					style={{
						...inputStyle,
						...selectSurface("var(--s2)"),
						flex: "0 0 auto",
						width: 116,
						height: CHIP_HEIGHT_PX,
						padding: "0 26px 0 10px",
						borderRadius: "var(--r-chip)",
						fontFamily: "var(--sans)",
						color: "var(--t2)",
						cursor: "pointer",
					}}
				>
					<option value="">+ Attribute</option>
					{available.map(({ name }) => (
						<option key={name} value={name}>
							{name}
						</option>
					))}
				</select>
			</span>
			{added && (
				<AttributeCard
					key={added.name}
					runId={runId}
					attribute={added}
					mode="add"
					triggerRef={triggerRef}
					onClose={() => setAdded(null)}
				/>
			)}
		</>
	);
}

interface AttributeCardProps {
	runId: string;
	attribute: Attribute;
	/** The server refuses to set an inactive attribute, so it can only be removed. */
	mode: "add" | "edit" | "inactive";
	triggerRef: RefObject<HTMLElement>;
	onClose: () => void;
}

function AttributeCard({ runId, attribute, mode, triggerRef, onClose }: AttributeCardProps) {
	const { name, type } = attribute;
	const queryClient = useQueryClient();
	const [initialValue] = useState(attribute.value);
	const [value, setValue] = useState<AttributeValue>(initialValue);
	const [isConfirmingRemove, setIsConfirmingRemove] = useState(false);
	const [isSaving, setIsSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const titleId = useId();
	const valueRef = useRef<HTMLInputElement & HTMLSelectElement>(null);
	const closeButtonRef = useRef<HTMLButtonElement>(null);

	const canSave = value !== "" && !isSaving;

	const save = async (request: () => Promise<void>) => {
		setIsSaving(true);
		setError(null);
		try {
			await request();
			queryClient.invalidateQueries({ queryKey: ["workflow-runs"] });
			await queryClient.invalidateQueries({ queryKey: ["workflow-run-attributes", runId] });
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to save the attribute");
			setIsConfirmingRemove(false);
			setIsSaving(false);
		}
	};

	const handleSubmit = (event: FormEvent) => {
		event.preventDefault();
		if (!canSave || mode === "inactive") return;
		if (mode === "edit" && value === initialValue) {
			onClose();
			return;
		}
		save(() => namespaceAuthedClient.workflowRun.setAttributesV1({ id: runId, attributes: [{ name, value }] }));
	};

	const handleRemove = () =>
		save(() => namespaceAuthedClient.workflowRun.removeAttributesV1({ id: runId, names: [name] }));

	const footerStyle = { display: "flex", alignItems: "center", gap: 8, marginTop: 14 };
	const titleStyle = {
		fontSize: 13,
		fontWeight: 600,
		lineHeight: 1.35,
		color: "var(--t0)",
		overflowWrap: "anywhere" as const,
	};

	return (
		<PopoverCard
			triggerRef={triggerRef}
			alignment="left"
			role="dialog"
			labelledBy={titleId}
			initialFocusRef={mode === "inactive" ? closeButtonRef : valueRef}
			onEscape={onClose}
			onClickOutside={() => {
				// A stray click should not lose what was typed.
				if (value === initialValue) onClose();
			}}
		>
			{isConfirmingRemove ? (
				<>
					<div id={titleId} style={titleStyle}>
						Remove {name} from this run?
					</div>
					<div style={{ ...footerStyle, justifyContent: "flex-end" }}>
						<button type="button" onClick={() => setIsConfirmingRemove(false)} style={btnSecondary()}>
							Back
						</button>
						<button
							type="button"
							disabled={isSaving}
							onClick={handleRemove}
							style={{
								...btnSecondary(),
								background: "var(--accent-red)",
								border: "1px solid transparent",
								color: "var(--s1)",
								opacity: isSaving ? 0.5 : 1,
							}}
						>
							{isSaving ? "Removing…" : "Remove"}
						</button>
					</div>
				</>
			) : (
				<form onSubmit={handleSubmit}>
					<div id={titleId} style={{ ...titleStyle, marginBottom: 9 }}>
						{mode === "inactive" ? `${name} is inactive` : `${mode === "add" ? "Add" : "Edit"} ${name}`}
					</div>
					{mode === "inactive" ? (
						<>
							<div style={{ display: "flex", alignItems: "center", gap: 4, marginBottom: 6 }}>
								<span
									style={{
										minWidth: 0,
										fontFamily: "var(--mono)",
										fontSize: 12,
										color: "var(--t0)",
										overflowWrap: "anywhere",
									}}
								>
									{value === "" ? '""' : String(value)}
								</span>
								{typeof value === "string" && value !== "" && <CopyButton text={value} title="Copy the value" />}
							</div>
							<p style={{ margin: 0, fontSize: 12, lineHeight: 1.5, color: "var(--t2)" }}>
								You can remove it from this run, but not change it.
							</p>
						</>
					) : type === "string" ? (
						<div style={{ position: "relative" }}>
							<input
								ref={valueRef}
								type="text"
								aria-label="Value"
								value={String(value)}
								onChange={(e) => setValue(e.target.value)}
								placeholder="Value"
								style={mode === "edit" ? { ...inputStyle, paddingRight: 36 } : inputStyle}
								{...inputFocusProps}
							/>
							{mode === "edit" && value !== "" && (
								<span
									style={{ position: "absolute", top: 0, bottom: 0, right: 7, display: "flex", alignItems: "center" }}
								>
									<CopyButton text={String(value)} title="Copy the value" />
								</span>
							)}
						</div>
					) : (
						<select
							ref={valueRef}
							aria-label="Value"
							value={String(value)}
							onChange={(e) => setValue(e.target.value === "true")}
							style={{ ...inputStyle, ...selectSurface("var(--s2)"), cursor: "pointer" }}
						>
							<option value="true">true</option>
							<option value="false">false</option>
						</select>
					)}
					{error && (
						<p role="alert" style={{ margin: "8px 0 0", fontSize: 12, lineHeight: 1.5, color: "var(--accent-red)" }}>
							{error}
						</p>
					)}
					<div style={footerStyle}>
						{mode !== "add" && (
							<button
								type="button"
								onClick={() => setIsConfirmingRemove(true)}
								style={{
									padding: "7px 0",
									background: "none",
									border: "none",
									fontFamily: "var(--sans)",
									fontSize: 12.5,
									fontWeight: 500,
									color: "var(--accent-red)",
									cursor: "pointer",
								}}
							>
								Remove
							</button>
						)}
						<button
							ref={closeButtonRef}
							type="button"
							onClick={onClose}
							style={{ ...btnSecondary(), marginLeft: "auto" }}
						>
							{mode === "inactive" ? "Close" : "Cancel"}
						</button>
						{mode !== "inactive" && (
							<button
								type="submit"
								disabled={!canSave}
								style={{ ...btnPrimary(), opacity: canSave ? 1 : 0.5, cursor: canSave ? "pointer" : "not-allowed" }}
							>
								{isSaving ? "Saving…" : "Save"}
							</button>
						)}
					</div>
				</form>
			)}
		</PopoverCard>
	);
}
