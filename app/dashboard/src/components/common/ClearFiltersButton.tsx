import { useState } from "react";

import { ClearFiltersIcon } from "./Icons";

interface ClearFiltersButtonProps {
	/** Clears every filter on the page. Undefined when none is set, which disables the button. */
	onClear: (() => void) | undefined;
}

export function ClearFiltersButton({ onClear }: ClearFiltersButtonProps) {
	const [isHovered, setIsHovered] = useState(false);
	const isEnabled = onClear !== undefined;

	return (
		<button
			type="button"
			onClick={() => {
				// The click disables the button under the pointer, and a disabled button may not report the pointer leaving.
				setIsHovered(false);
				onClear?.();
			}}
			onMouseEnter={() => setIsHovered(true)}
			onMouseLeave={() => setIsHovered(false)}
			disabled={!isEnabled}
			title="Clear filters"
			aria-label="Clear filters"
			style={{
				flex: "0 0 auto",
				marginLeft: "auto",
				display: "inline-flex",
				alignItems: "center",
				justifyContent: "center",
				width: 35,
				height: 35,
				padding: 0,
				border: "1px solid transparent",
				borderRadius: "var(--r-control)",
				background: isEnabled && isHovered ? "var(--s3)" : "var(--s2)",
				color: isEnabled ? "var(--t2)" : "var(--t4)",
				cursor: isEnabled ? "pointer" : "default",
				transition: "background-color .16s ease, color .16s ease",
			}}
		>
			<ClearFiltersIcon className="w-[18px] h-[18px]" />
		</button>
	);
}
