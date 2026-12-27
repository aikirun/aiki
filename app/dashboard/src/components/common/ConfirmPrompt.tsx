import { type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { WarningIcon } from "./Icons";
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

const VIEWPORT_MARGIN_PX = 12;
const TRIGGER_GAP_PX = 10;
const NOTCH_INSET_PX = 16;

interface CardPlacement {
	side: "below" | "above";
	topPx: number;
	leftPx: number;
	notchLeftPx: number;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

function placeCard(trigger: DOMRect, cardWidthPx: number, cardHeightPx: number): CardPlacement {
	const viewportWidthPx = document.documentElement.clientWidth;
	const viewportHeightPx = document.documentElement.clientHeight;
	// With the right edges lined up, the confirm button in the card's corner sits under the trigger.
	const leftPx = clamp(
		trigger.right - cardWidthPx,
		VIEWPORT_MARGIN_PX,
		viewportWidthPx - VIEWPORT_MARGIN_PX - cardWidthPx
	);
	const notchLeftPx = clamp(trigger.left + trigger.width / 2 - leftPx, NOTCH_INSET_PX, cardWidthPx - NOTCH_INSET_PX);
	const belowTopPx = trigger.bottom + TRIGGER_GAP_PX;
	const aboveTopPx = trigger.top - TRIGGER_GAP_PX - cardHeightPx;
	const fitsBelow = belowTopPx + cardHeightPx <= viewportHeightPx - VIEWPORT_MARGIN_PX;
	if (fitsBelow || aboveTopPx < VIEWPORT_MARGIN_PX) {
		return { side: "below", topPx: belowTopPx, leftPx, notchLeftPx };
	}
	return { side: "above", topPx: aboveTopPx, leftPx, notchLeftPx };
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
	const cardRef = useRef<HTMLDivElement>(null);
	const cancelButtonRef = useRef<HTMLButtonElement>(null);
	const [placement, setPlacement] = useState<CardPlacement | null>(null);
	const questionId = useId();
	const detailId = useId();

	useLayoutEffect(() => {
		const place = () => {
			const trigger = triggerRef.current?.firstElementChild;
			const card = cardRef.current;
			if (!trigger || !card) {
				return;
			}
			setPlacement(placeCard(trigger.getBoundingClientRect(), card.offsetWidth, card.offsetHeight));
		};
		place();
		// The dashboard scrolls inside its main pane rather than the window. A capturing listener hears that scroll.
		window.addEventListener("scroll", place, true);
		window.addEventListener("resize", place);
		return () => {
			window.removeEventListener("scroll", place, true);
			window.removeEventListener("resize", place);
		};
	}, [triggerRef]);

	// The card stays hidden until it is placed, and a hidden button cannot take focus.
	const isPlaced = placement !== null;
	useEffect(() => {
		if (isPlaced) {
			cancelButtonRef.current?.focus({ preventScroll: true });
		}
	}, [isPlaced]);

	const backOut = () => {
		onCancel();
		const trigger = triggerRef.current?.firstElementChild;
		if (trigger instanceof HTMLElement) {
			trigger.focus({ preventScroll: true });
		}
	};

	useEffect(() => {
		const handlePointerDown = (event: PointerEvent) => {
			if (!(event.target instanceof Node)) {
				return;
			}
			if (cardRef.current?.contains(event.target) || triggerRef.current?.contains(event.target)) {
				return;
			}
			onCancel();
		};
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") {
				return;
			}
			onCancel();
			const trigger = triggerRef.current?.firstElementChild;
			if (trigger instanceof HTMLElement) {
				trigger.focus({ preventScroll: true });
			}
		};
		document.addEventListener("pointerdown", handlePointerDown);
		document.addEventListener("keydown", handleKeyDown);
		return () => {
			document.removeEventListener("pointerdown", handlePointerDown);
			document.removeEventListener("keydown", handleKeyDown);
		};
	}, [triggerRef, onCancel]);

	const notchBorder = "1px solid var(--b0)";

	return createPortal(
		<div
			ref={cardRef}
			role="alertdialog"
			aria-labelledby={questionId}
			aria-describedby={detail === undefined ? undefined : detailId}
			className="anim-in"
			style={{
				position: "fixed",
				top: placement?.topPx ?? 0,
				left: placement?.leftPx ?? 0,
				visibility: placement ? "visible" : "hidden",
				zIndex: 60,
				width: `min(300px, calc(100vw - ${2 * VIEWPORT_MARGIN_PX}px))`,
				background: "var(--s1)",
				border: "1px solid var(--b0)",
				borderRadius: "var(--r-panel)",
				boxShadow: "0 20px 44px -18px rgba(23, 23, 26, 0.32), 0 2px 6px var(--shadow)",
				padding: "14px 14px 12px",
			}}
		>
			{placement && (
				<div
					aria-hidden="true"
					style={{
						position: "absolute",
						left: placement.notchLeftPx - 5,
						width: 10,
						height: 10,
						background: "var(--s1)",
						transform: "rotate(45deg)",
						...(placement.side === "below"
							? { top: -6, borderLeft: notchBorder, borderTop: notchBorder }
							: { bottom: -6, borderRight: notchBorder, borderBottom: notchBorder }),
					}}
				/>
			)}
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
		</div>,
		document.body
	);
}
