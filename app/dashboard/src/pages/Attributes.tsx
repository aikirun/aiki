import type { AttributeDefinition, AttributeType } from "@aikirun/types/attribute";
import { ORPCError } from "@orpc/client";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";

import { namespaceAuthedClient } from "../api/client";
import { useAttributes } from "../api/hooks";
import { ConfirmPrompt } from "../components/common/ConfirmPrompt";
import {
	btnPrimary,
	btnSecondary,
	card,
	cardGrid,
	chipNeutral,
	chipStatus,
	inputFocusProps,
	inputStyle,
	LIST_ROWS,
	primaryHover,
	secondaryHover,
	selectSurface,
} from "../components/common/ui";
import { ATTRIBUTE_STATUS_CONFIG } from "../constants/attribute-status";

const rowButton = { fontSize: 11.5, padding: "5px 12px" };
const errorText = { margin: 0, fontSize: 12, lineHeight: 1.5, color: "var(--accent-red)" };

export function Attributes() {
	const { data, isLoading, error } = useAttributes();
	const [isAdding, setIsAdding] = useState(false);
	const attributes = data?.attributes ?? [];

	return (
		<div className="anim-in" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
			<div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16 }}>
				<div>
					<h1 style={{ margin: 0, fontSize: 20, fontWeight: 800, letterSpacing: "-0.03em", color: "var(--t0)" }}>
						Attributes
					</h1>
					<p style={{ margin: "4px 0 0", fontSize: 13, lineHeight: 1.5, color: "var(--t2)" }}>
						Labels that workflow runs can have, and that you can find them by.
					</p>
				</div>
				{!isAdding && (
					<button
						type="button"
						onClick={() => setIsAdding(true)}
						style={{ ...btnPrimary(), flexShrink: 0 }}
						{...primaryHover}
					>
						Add attribute
					</button>
				)}
			</div>

			{isAdding && <AddAttributeForm onClose={() => setIsAdding(false)} />}

			{isLoading ? (
				<div className="animate-pulse" style={{ ...card, height: 156 }} />
			) : attributes.length === 0 ? (
				<div style={{ ...card, padding: "48px 24px", textAlign: "center" }}>
					<p style={{ margin: 0, fontSize: 17, fontWeight: 700, letterSpacing: "-0.024em", color: "var(--t0)" }}>
						{error ? "Could not load attributes" : "No attributes yet"}
					</p>
					<p style={{ margin: "8px 0 0", fontSize: 14, lineHeight: 1.6, color: "var(--t3)" }}>
						{error ? error.message : "Add a name here, or activate it from code, before a run uses it."}
					</p>
				</div>
			) : (
				<div className={LIST_ROWS} style={cardGrid}>
					{attributes.map((attribute) => (
						<AttributeRow key={attribute.name} attribute={attribute} />
					))}
				</div>
			)}
		</div>
	);
}

function AddAttributeForm({ onClose }: { onClose: () => void }) {
	const queryClient = useQueryClient();
	const [name, setName] = useState("");
	const [type, setType] = useState<AttributeType>("string");
	const [isSaving, setIsSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const nameInputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		nameInputRef.current?.focus();
	}, []);

	const trimmedName = name.trim();
	const canSubmit = trimmedName !== "" && !isSaving;

	const handleSubmit = async (event: FormEvent) => {
		event.preventDefault();
		if (!canSubmit) return;

		setIsSaving(true);
		setError(null);
		try {
			await namespaceAuthedClient.attribute.activateV1({ attributes: [{ name: trimmedName, type }] });
			await queryClient.invalidateQueries({ queryKey: ["attributes"] });
			onClose();
		} catch (err) {
			if (err instanceof ORPCError && err.code === "BAD_REQUEST") {
				setError("A name has 1 to 64 letters (a-z, A-Z), digits, _, - or ., and starts with a letter.");
			} else {
				setError(err instanceof Error ? err.message : "Failed to add the attribute");
			}
			setIsSaving(false);
		}
	};

	return (
		<form
			onSubmit={handleSubmit}
			style={{ ...card, padding: "14px 16px", display: "flex", flexDirection: "column", gap: 10 }}
		>
			<div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
				<div style={{ flex: "1 1 200px", minWidth: 0 }}>
					<input
						ref={nameInputRef}
						type="text"
						aria-label="Name"
						value={name}
						onChange={(e) => setName(e.target.value)}
						placeholder="Name, such as customer"
						style={inputStyle}
						{...inputFocusProps}
					/>
				</div>
				<select
					aria-label="Type"
					value={type}
					onChange={(e) => setType(e.target.value === "boolean" ? "boolean" : "string")}
					style={{ ...inputStyle, ...selectSurface("var(--s2)"), flex: "0 0 auto", width: "auto", cursor: "pointer" }}
				>
					<option value="string">string</option>
					<option value="boolean">boolean</option>
				</select>
				<button
					type="submit"
					disabled={!canSubmit}
					style={{ ...btnPrimary(), opacity: canSubmit ? 1 : 0.5, cursor: canSubmit ? "pointer" : "not-allowed" }}
				>
					{isSaving ? "Adding…" : "Add"}
				</button>
				<button type="button" onClick={onClose} style={btnSecondary()} {...secondaryHover}>
					Cancel
				</button>
			</div>
			{error ? (
				<p role="alert" style={errorText}>
					{error}
				</p>
			) : (
				<p style={{ margin: 0, fontSize: 12, lineHeight: 1.5, color: "var(--t3)" }}>
					The type cannot change once a run has the attribute.
				</p>
			)}
		</form>
	);
}

function AttributeRow({ attribute }: { attribute: AttributeDefinition }) {
	const { name, type, status } = attribute;
	const queryClient = useQueryClient();
	const [isConfirming, setIsConfirming] = useState(false);
	const [isSaving, setIsSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const statusConfig = ATTRIBUTE_STATUS_CONFIG[status];

	const save = async (request: () => Promise<void>) => {
		setIsConfirming(false);
		setIsSaving(true);
		setError(null);
		try {
			await request();
			await queryClient.invalidateQueries({ queryKey: ["attributes"] });
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to update the attribute");
		} finally {
			setIsSaving(false);
		}
	};

	const savingStyle = isSaving ? { opacity: 0.5, cursor: "not-allowed" } : {};

	return (
		<div style={{ padding: "12px 18px", display: "flex", flexDirection: "column", gap: 8 }}>
			<div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
				<div style={{ display: "flex", alignItems: "center", gap: 8, flex: "1 1 220px", minWidth: 0 }}>
					<span
						title={name}
						style={{
							minWidth: 0,
							overflow: "hidden",
							textOverflow: "ellipsis",
							whiteSpace: "nowrap",
							fontFamily: "var(--mono)",
							fontSize: 13,
							fontWeight: 600,
							color: status === "active" ? "var(--t0)" : "var(--t3)",
						}}
					>
						{name}
					</span>
					<span style={{ ...chipNeutral(), flexShrink: 0 }}>{type}</span>
					<span style={{ ...chipStatus(statusConfig.color), flexShrink: 0 }}>{statusConfig.label}</span>
				</div>
				{status === "active" ? (
					<ConfirmPrompt
						isOpen={isConfirming}
						question={`Deactivate ${name}?`}
						detail="New runs that set it will be refused. Runs that have it keep it, and you can still find them by it."
						confirmLabel="Deactivate"
						onConfirm={() => save(() => namespaceAuthedClient.attribute.deactivateV1({ name }))}
						onCancel={() => setIsConfirming(false)}
					>
						<button
							type="button"
							disabled={isSaving}
							onClick={() => setIsConfirming(true)}
							style={{ ...btnSecondary(), ...rowButton, ...savingStyle }}
						>
							Deactivate
						</button>
					</ConfirmPrompt>
				) : (
					<button
						type="button"
						disabled={isSaving}
						onClick={() => save(() => namespaceAuthedClient.attribute.activateV1({ attributes: [{ name, type }] }))}
						style={{ ...btnSecondary(), ...rowButton, ...savingStyle }}
					>
						Activate
					</button>
				)}
			</div>
			{error && (
				<p role="alert" style={errorText}>
					{error}
				</p>
			)}
		</div>
	);
}
