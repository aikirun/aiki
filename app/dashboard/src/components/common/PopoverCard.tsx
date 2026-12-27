import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const VIEWPORT_MARGIN_PX = 12;
const TRIGGER_GAP_PX = 10;
const NOTCH_INSET_PX = 16;

/** Which edge of the card lines up with the same edge of what it opens from. */
type CardAlignment = "left" | "right";

interface CardPlacement {
	side: "below" | "above";
	topPx: number;
	leftPx: number;
	notchLeftPx: number;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

function placeCard(
	trigger: DOMRect,
	alignment: CardAlignment,
	cardWidthPx: number,
	cardHeightPx: number
): CardPlacement {
	const viewportWidthPx = document.documentElement.clientWidth;
	const viewportHeightPx = document.documentElement.clientHeight;
	const leftPx = clamp(
		alignment === "left" ? trigger.left : trigger.right - cardWidthPx,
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

interface PopoverCardProps {
	/** Wraps what the card opens from. The card is placed against its first child. */
	triggerRef: RefObject<HTMLElement>;
	alignment: CardAlignment;
	role: "dialog" | "alertdialog";
	labelledBy: string;
	describedBy?: string;
	initialFocusRef: RefObject<HTMLElement>;
	onEscape: () => void;
	onClickOutside: () => void;
	children: ReactNode;
}

/** A card that floats next to what opened it, so nothing on the page moves. */
export function PopoverCard({
	triggerRef,
	alignment,
	role,
	labelledBy,
	describedBy,
	initialFocusRef,
	onEscape,
	onClickOutside,
	children,
}: PopoverCardProps) {
	const cardRef = useRef<HTMLDivElement>(null);
	const [placement, setPlacement] = useState<CardPlacement | null>(null);

	useLayoutEffect(() => {
		const place = () => {
			const trigger = triggerRef.current?.firstElementChild;
			const card = cardRef.current;
			if (!trigger || !card) {
				return;
			}
			setPlacement(placeCard(trigger.getBoundingClientRect(), alignment, card.offsetWidth, card.offsetHeight));
		};
		place();
		// The dashboard scrolls inside its main pane rather than the window. A capturing listener hears that scroll.
		window.addEventListener("scroll", place, true);
		window.addEventListener("resize", place);
		return () => {
			window.removeEventListener("scroll", place, true);
			window.removeEventListener("resize", place);
		};
	}, [triggerRef, alignment]);

	// The card stays hidden until it is placed, and a hidden element cannot take focus.
	const isPlaced = placement !== null;
	useEffect(() => {
		if (isPlaced) {
			initialFocusRef.current?.focus({ preventScroll: true });
		}
	}, [isPlaced, initialFocusRef]);

	useEffect(() => {
		const handlePointerDown = (event: PointerEvent) => {
			if (!(event.target instanceof Node)) {
				return;
			}
			if (cardRef.current?.contains(event.target) || triggerRef.current?.contains(event.target)) {
				return;
			}
			onClickOutside();
		};
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				onEscape();
			}
		};
		document.addEventListener("pointerdown", handlePointerDown);
		document.addEventListener("keydown", handleKeyDown);
		return () => {
			document.removeEventListener("pointerdown", handlePointerDown);
			document.removeEventListener("keydown", handleKeyDown);
		};
	}, [triggerRef, onEscape, onClickOutside]);

	const notchBorder = "1px solid var(--b0)";

	return createPortal(
		// biome-ignore lint/a11y/useAriaPropsSupportedByRole: dialog and alertdialog both support them
		<div
			ref={cardRef}
			role={role}
			aria-labelledby={labelledBy}
			aria-describedby={describedBy}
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
			{children}
		</div>,
		document.body
	);
}
