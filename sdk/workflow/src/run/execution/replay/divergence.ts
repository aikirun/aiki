import type { NonEmptyArray } from "@aikirun/lib/collection/array";
import { formatDuration } from "@aikirun/lib/duration";
import type { ReplayableCall, UnconsumedManifestEntry } from "@aikirun/types/workflow/run";

const MAX_LISTED_ENTRIES = 5;

export function describeDivergence(
	call: ReplayableCall,
	unconsumedEntries: NonEmptyArray<UnconsumedManifestEntry>
): string {
	const listedEntries = unconsumedEntries.slice(0, MAX_LISTED_ENTRIES).map(describeCall);
	const unlistedCount = unconsumedEntries.length - listedEntries.length;
	if (unlistedCount > 0) {
		listedEntries.push(`and ${unlistedCount} more`);
	}
	return `the code called ${describeCall(call)}, but the next unused entries are ${listedEntries.join(", ")}`;
}

function describeCall(call: ReplayableCall): string {
	switch (call.type) {
		case "task":
			return `task "${call.name}" (${describeInputHash(call.inputHash)})`;
		case "child_workflow": {
			const identity =
				call.referenceId !== undefined ? `reference "${call.referenceId}"` : describeInputHash(call.inputHash);
			return `child workflow "${call.name}" version "${call.versionId}" (${identity})`;
		}
		case "sleep":
			return `sleep ${formatDuration(call.durationMs)}`;
		default:
			return call satisfies never;
	}
}

/** Hashes may start with the same prefix, so only the end tells two inputs apart. */
function describeInputHash(inputHash: string): string {
	return `input ${inputHash.slice(-8)}`;
}
