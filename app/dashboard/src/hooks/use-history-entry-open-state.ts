import { useCallback, useState } from "react";
import { useLocation } from "react-router-dom";

const openStateByLocationKey = new Map<string, Map<string, boolean>>();

export function useHistoryEntryOpenState(rowKey: string, initiallyOpen: boolean): [boolean, (isOpen: boolean) => void] {
	const { key: locationKey } = useLocation();
	const [isOpen, setIsOpen] = useState(() => openStateByLocationKey.get(locationKey)?.get(rowKey) ?? initiallyOpen);

	const setOpenState = useCallback(
		(nextIsOpen: boolean) => {
			setIsOpen(nextIsOpen);
			let openStateByRowKey = openStateByLocationKey.get(locationKey);
			if (!openStateByRowKey) {
				openStateByRowKey = new Map();
				openStateByLocationKey.set(locationKey, openStateByRowKey);
			}
			openStateByRowKey.set(rowKey, nextIsOpen);
		},
		[locationKey, rowKey]
	);

	return [isOpen, setOpenState];
}
