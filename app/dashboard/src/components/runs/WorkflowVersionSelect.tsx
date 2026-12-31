import { disabledFieldStyle, inputStyle, selectSurface } from "../common/ui";

interface WorkflowVersionSelectProps {
	/** The picked workflow's versions, newest first. Undefined until a workflow is picked. */
	versionIds: string[] | undefined;
	/** The chosen version, or "" for the newest. */
	value: string;
	offReason?: string;
	onChange: (versionId: string) => void;
}

export function WorkflowVersionSelect({ versionIds, value, offReason, onChange }: WorkflowVersionSelectProps) {
	const hasVersions = versionIds !== undefined && versionIds.length > 0;
	const isOff = offReason !== undefined || !hasVersions;

	return (
		<select
			aria-label="Version"
			value={hasVersions ? value || (versionIds[0] ?? "") : ""}
			disabled={isOff}
			title={offReason}
			onChange={(e) => onChange(e.target.value)}
			style={{
				...inputStyle,
				cursor: "pointer",
				...(isOff ? disabledFieldStyle : {}),
				...selectSurface(isOff ? "transparent" : "var(--s2)", isOff),
				// A fixed width, so that the name field beside it keeps one width whether or not a workflow is picked.
				flex: "0 0 auto",
				width: 104,
				fontFamily: hasVersions ? "var(--mono)" : "var(--sans)",
			}}
		>
			{hasVersions ? (
				versionIds.map((versionId) => (
					<option key={versionId} value={versionId}>
						{versionId.slice(0, 8)}
					</option>
				))
			) : (
				<option value="">Version</option>
			)}
		</select>
	);
}
