import { type ReactNode, type RefObject, useId, useRef } from "react";

import { WarningIcon } from "./Icons";
import { PopoverCard } from "./PopoverCard";
import { btnSecondary } from "./ui";
import { tint } from "../../constants/status-colors";

interface ConfirmPromptProps {
	isOpen: boolean;
	question: string;
	/** A line under the question on what the action costs. */
	detail?: string;
	/** What the button that carries out the action says. Name the action: "Revoke key", not "Confirm". */
	confirmLabel: string;
	/** What the button that backs out says. Set it when the action is itself a cancellation. */
	cancelLabel?: string;
	onConfirm: () => void;
	onCancel: () => void;
	/** The button that starts the action. */
	children: ReactNode;
}

/**
 * The question an action that cannot be undone asks before it runs. It opens in a card under the
 * button that starts the action, so nothing in the row moves, and the confirm button lands a short
 * step below that button.
 */
export function ConfirmPrompt({
	isOpen,
	question,
	detail,
	confirmLabel,
	cancelLabel = "Cancel",
	onConfirm,
	onCancel,
	children,
}: ConfirmPromptProps) {
	const triggerRef = useRef<HTMLSpanElement>(null);

	return (
		<>
			{/* Has no box of its own, so the button stays an item of its row's layout. */}
			<span ref={triggerRef} style={{ display: "contents" }}>
				{children}
			</span>
			{isOpen && (
				<ConfirmCard
					triggerRef={triggerRef}
					question={question}
					detail={detail}
					confirmLabel={confirmLabel}
					cancelLabel={cancelLabel}
					onConfirm={onConfirm}
					onCancel={onCancel}
				/>
			)}
		</>
	);
}

interface ConfirmCardProps {
	triggerRef: RefObject<HTMLSpanElement>;
	question: string;
	detail: string | undefined;
	confirmLabel: string;
	cancelLabel: string;
	onConfirm: () => void;
	onCancel: () => void;
}

function ConfirmCard({
	triggerRef,
	question,
	detail,
	confirmLabel,
	cancelLabel,
	onConfirm,
	onCancel,
}: ConfirmCardProps) {
	const cancelButtonRef = useRef<HTMLButtonElement>(null);
	const questionId = useId();
	const detailId = useId();

	const backOut = () => {
		onCancel();
		const trigger = triggerRef.current?.firstElementChild;
		if (trigger instanceof HTMLElement) {
			trigger.focus({ preventScroll: true });
		}
	};

	return (
		<PopoverCard
			triggerRef={triggerRef}
			// With the right edges lined up, the confirm button in the card's corner sits under the trigger.
			alignment="right"
			role="alertdialog"
			labelledBy={questionId}
			describedBy={detail === undefined ? undefined : detailId}
			initialFocusRef={cancelButtonRef}
			onEscape={backOut}
			onClickOutside={onCancel}
		>
			<div style={{ display: "flex", gap: 11 }}>
				<div
					style={{
						flex: "none",
						width: 28,
						height: 28,
						borderRadius: 8,
						display: "grid",
						placeItems: "center",
						background: tint("var(--accent-red)"),
						color: "var(--accent-red)",
					}}
				>
					<WarningIcon />
				</div>
				<div style={{ minWidth: 0, paddingTop: 1 }}>
					<div id={questionId} style={{ fontSize: 13, fontWeight: 600, color: "var(--t0)", lineHeight: 1.35 }}>
						{question}
					</div>
					{detail !== undefined && (
						<div id={detailId} style={{ fontSize: 12, color: "var(--t2)", lineHeight: 1.5, marginTop: 3 }}>
							{detail}
						</div>
					)}
				</div>
			</div>
			<div
				style={{
					display: "flex",
					justifyContent: "flex-end",
					gap: 8,
					marginTop: 12,
					paddingTop: 10,
					borderTop: "1px solid var(--b-sep)",
				}}
			>
				<button ref={cancelButtonRef} type="button" onClick={backOut} style={{ ...btnSecondary(), boxShadow: "none" }}>
					{cancelLabel}
				</button>
				<button
					type="button"
					onClick={onConfirm}
					style={{
						...btnSecondary(),
						background: "var(--accent-red)",
						border: "1px solid transparent",
						boxShadow: "none",
						// The surface colour reads on the red fill in both themes: white in light, near-black in dark.
						color: "var(--s1)",
					}}
				>
					{confirmLabel}
				</button>
			</div>
		</PopoverCard>
	);
}
