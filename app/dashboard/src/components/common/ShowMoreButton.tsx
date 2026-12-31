import { btnSecondary, secondaryHover } from "./ui";

interface ShowMoreButtonProps {
	label: string;
	isLoading: boolean;
	onClick: () => void;
}

export function ShowMoreButton({ label, isLoading, onClick }: ShowMoreButtonProps) {
	return (
		<div style={{ display: "flex", justifyContent: "center", marginTop: 16 }}>
			<button
				type="button"
				disabled={isLoading}
				onClick={onClick}
				style={{
					...btnSecondary(),
					fontSize: 12,
					padding: "6px 14px",
					opacity: isLoading ? 0.6 : 1,
					cursor: isLoading ? "wait" : "pointer",
				}}
				{...(isLoading ? {} : secondaryHover)}
			>
				{isLoading ? "Loading…" : label}
			</button>
		</div>
	);
}
