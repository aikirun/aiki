import { useLayoutEffect, useRef } from "react";
import { Outlet, useLocation, useNavigationType } from "react-router-dom";

import { Sidebar } from "./Sidebar";
import { useAuth } from "../../auth/AuthProvider";
import { useRecordPreviousHistoryEntries } from "../../hooks/previous-history-entry";
import { btnPrimary, card, primaryHover } from "../common/ui";

function NoNamespaceAccess() {
	const { activeOrganization, refreshNamespaces } = useAuth();

	return (
		<div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%" }}>
			<div style={{ ...card, textAlign: "center", maxWidth: 420, padding: "36px 32px" }}>
				<h2 style={{ fontSize: 19, fontWeight: 800, letterSpacing: "-0.03em", color: "var(--t0)", margin: "0 0 8px" }}>
					No namespaces available
				</h2>
				<p style={{ fontSize: 13.5, color: "var(--t2)", lineHeight: 1.6, margin: "0 0 20px" }}>
					You don't have access to any namespaces in{" "}
					<strong style={{ color: "var(--t0)", fontWeight: 600 }}>{activeOrganization?.name}</strong>. Ask an
					organization admin to add you to a namespace.
				</p>
				<button type="button" onClick={() => refreshNamespaces()} style={btnPrimary()} {...primaryHover}>
					Refresh
				</button>
			</div>
		</div>
	);
}

// The page scrolls inside <main>, not the window, so the browser has no position of its own to restore.
const scrollTopByLocationKey = new Map<string, number>();
const RESTORE_WAIT_MS = 5_000;
const USER_INPUT_EVENTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

export function AppShell() {
	const { activeNamespace } = useAuth();
	const location = useLocation();
	const navigationType = useNavigationType();
	const isSettingsRoute = location.pathname.startsWith("/settings");
	const mainRef = useRef<HTMLElement>(null);
	const pathnameRef = useRef(location.pathname);
	useRecordPreviousHistoryEntries();

	useLayoutEffect(() => {
		const main = mainRef.current;
		if (!main) {
			return;
		}
		const isNewPage = pathnameRef.current !== location.pathname;
		pathnameRef.current = location.pathname;

		const saveScrollTop = () => {
			scrollTopByLocationKey.set(location.key, main.scrollTop);
		};
		main.addEventListener("scroll", saveScrollTop, { passive: true });

		const savedScrollTop = navigationType === "POP" ? scrollTopByLocationKey.get(location.key) : undefined;
		if (savedScrollTop === undefined) {
			if (isNewPage) {
				main.scrollTop = 0;
			}
			return () => {
				main.removeEventListener("scroll", saveScrollTop);
			};
		}

		// The page may still be loading, so the position is applied again each time it grows.
		const resizeObserver = new ResizeObserver(applySavedScrollTop);
		const timeoutId = setTimeout(stopRestoring, RESTORE_WAIT_MS);
		function applySavedScrollTop() {
			if (!main || savedScrollTop === undefined) {
				return;
			}
			main.scrollTop = savedScrollTop;
			if (Math.abs(main.scrollTop - savedScrollTop) < 1) {
				stopRestoring();
			}
		}
		function stopRestoring() {
			resizeObserver.disconnect();
			clearTimeout(timeoutId);
			for (const eventName of USER_INPUT_EVENTS) {
				main?.removeEventListener(eventName, stopRestoring);
			}
		}
		for (const eventName of USER_INPUT_EVENTS) {
			main.addEventListener(eventName, stopRestoring, { passive: true });
		}
		if (main.firstElementChild) {
			resizeObserver.observe(main.firstElementChild);
		}
		applySavedScrollTop();

		return () => {
			main.removeEventListener("scroll", saveScrollTop);
			stopRestoring();
		};
	}, [location.key, location.pathname, navigationType]);

	return (
		<div style={{ display: "flex", height: "100vh", overflow: "hidden", background: "var(--bg)" }}>
			<Sidebar />
			<main ref={mainRef} className="app-canvas" style={{ flex: 1, overflowY: "auto" }}>
				{activeNamespace || isSettingsRoute ? (
					<div style={{ maxWidth: 780, margin: "0 auto", padding: "28px var(--pad-page) 64px" }}>
						<Outlet />
					</div>
				) : (
					<NoNamespaceAccess />
				)}
			</main>
		</div>
	);
}
