import type { WorkflowRunRecord } from "@aikirun/types/workflow/run";

import { DataBlock } from "../common/DataBlock";

interface DataTabProps {
	run: WorkflowRunRecord;
}

export function DataTab({ run }: DataTabProps) {
	const inputJson = run.input !== undefined ? JSON.stringify(run.input, null, 2) : "void";
	const optionsJson = run.options ? JSON.stringify(run.options, null, 2) : undefined;

	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
			<DataBlock label="Input" text={inputJson} encoded={run.clientCodecApplied || run.definitionInputCodecApplied} />

			{run.state.status === "completed" && (
				<DataBlock
					label="Output"
					text={run.state.output !== undefined ? JSON.stringify(run.state.output, null, 2) : "void"}
					tone="var(--on-code-green)"
					encoded={run.clientCodecApplied || run.state.definitionOutputCodecApplied}
				/>
			)}

			{optionsJson && <DataBlock label="Options" text={optionsJson} />}
		</div>
	);
}
