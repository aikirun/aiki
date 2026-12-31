import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import { edge, tint } from "../../constants/status-colors";

export function StatusStrip({
	color,
	glyph,
	link,
	children,
}: {
	color: string;
	glyph: string;
	link: { to: string; label: string } | undefined;
	children: ReactNode;
}) {
	return (
		<div
			style={{
				display: "flex",
				alignItems: "flex-start",
				gap: 10,
				padding: "9px 14px",
				background: tint(color),
				border: `1px solid ${edge(color)}`,
				borderRadius: "var(--r-panel)",
				marginBottom: 14,
				minWidth: 0,
				fontSize: 12.5,
				lineHeight: "20px",
			}}
		>
			<span aria-hidden="true" style={{ color, flexShrink: 0 }}>
				{glyph}
			</span>
			<div style={{ flex: "1 1 auto", minWidth: 0, color: "var(--t1)", overflowWrap: "anywhere" }}>{children}</div>
			{link && (
				<Link
					to={link.to}
					style={{
						flexShrink: 0,
						fontSize: 12,
						fontWeight: 600,
						color: "var(--accent-ink)",
						textDecoration: "none",
						whiteSpace: "nowrap",
					}}
				>
					{link.label} →
				</Link>
			)}
		</div>
	);
}
