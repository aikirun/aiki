import { useEffect, useRef } from "react";
import { type Location, useLocation, useNavigationType } from "react-router-dom";

// Each history entry this tab created, mapped to the entry directly before it in the browser's history.
const previousEntryByLocationKey = new Map<string, Location>();

export function useRecordPreviousHistoryEntries(): void {
	const location = useLocation();
	const navigationType = useNavigationType();
	const lastLocationRef = useRef(location);

	useEffect(() => {
		const lastLocation = lastLocationRef.current;
		lastLocationRef.current = location;
		if (lastLocation.key === location.key) {
			return;
		}
		if (navigationType === "PUSH") {
			previousEntryByLocationKey.set(location.key, lastLocation);
			return;
		}
		if (navigationType === "REPLACE") {
			const previousEntry = previousEntryByLocationKey.get(lastLocation.key);
			if (previousEntry) {
				previousEntryByLocationKey.set(location.key, previousEntry);
			}
		}
	}, [location, navigationType]);
}

export function getPreviousHistoryEntry(locationKey: string): Location | undefined {
	return previousEntryByLocationKey.get(locationKey);
}
