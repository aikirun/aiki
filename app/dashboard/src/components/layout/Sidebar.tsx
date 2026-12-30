import { type MouseEvent as ReactMouseEvent, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { useAuth } from "../../auth/AuthProvider";
import { useCapabilities } from "../../capabilities/CapabilitiesProvider";
import { getNamespaceDotColor } from "../../constants/namespace";
import { type ThemePreference, useTheme } from "../../hooks/useTheme";

const SIDEBAR_COLLAPSED_KEY = "aiki-sidebar-collapsed";

const NAV_ITEMS = [
	{ key: "/", label: "Runs", icon: "runs", end: true },
	{ key: "/schedules", label: "Schedules", icon: "schedules", end: false },
	{ key: "/attributes", label: "Attributes", icon: "attributes", end: false },
] as const;

type IconName = "runs" | "schedules" | "attributes" | "settings";

/** One stroked set at a single weight, so the rail reads as a family. */
function NavIcon({ name }: { name: IconName }) {
	const common = {
		width: 15,
		height: 15,
		viewBox: "0 0 16 16",
		fill: "none",
		stroke: "currentColor",
		strokeWidth: 1.4,
		strokeLinecap: "round" as const,
		strokeLinejoin: "round" as const,
		style: { display: "block", flexShrink: 0 },
	};
	if (name === "runs") {
		return (
			<svg {...common} aria-hidden="true">
				<path d="M6 4.2v7.6l6-3.8-6-3.8Z" />
			</svg>
		);
	}
	if (name === "schedules") {
		return (
			<svg {...common} aria-hidden="true">
				<circle cx="8" cy="8" r="6" />
				<path d="M8 4.8V8l2.2 1.6" />
			</svg>
		);
	}
	if (name === "attributes") {
		return (
			<svg {...common} aria-hidden="true">
				<path d="M8.4 2.5H3.5a1 1 0 0 0-1 1v4.9l5.3 5.3a1 1 0 0 0 1.4 0l4.5-4.5a1 1 0 0 0 0-1.4L8.4 2.5Z" />
				<circle cx="5.5" cy="5.5" r="0.6" />
			</svg>
		);
	}
	// Sliders rather than a gear: at 15px a toothed gear turns to mush, and a
	// radial gear is indistinguishable from the sun on the theme toggle below it.
	return (
		<svg {...common} aria-hidden="true">
			<path d="M2.5 4.5h11M2.5 11.5h11" />
			<circle cx="6" cy="4.5" r="1.6" />
			<circle cx="10.5" cy="11.5" r="1.6" />
		</svg>
	);
}

const SMALL_SCREEN_QUERY = "(max-width: 768px)";

export function Sidebar() {
	const [small, setSmall] = useState(() => window.matchMedia(SMALL_SCREEN_QUERY).matches);
	const [collapsed, setCollapsed] = useState(() => {
		if (window.matchMedia(SMALL_SCREEN_QUERY).matches) return true;
		return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
	});
	const manuallyCollapsed = useRef(localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true");

	/*
	 * On a phone the expanded rail is half the viewport. Taking that width out of the
	 * content leaves it around 130px, where every row overlaps its neighbour — so the
	 * rail floats over the page instead and a fixed 52px spacer holds its place.
	 *
	 * It floats the whole time it is on a phone, not only while it is open: taken out
	 * of the flow only when open, the content would be back in the flow for the 200ms
	 * the rail spends animating shut, reflowing the whole page down to 200px and back.
	 */
	const floating = small;
	const scrimShown = small && !collapsed;

	const location = useLocation();
	const navigate = useNavigate();
	const { signOut, user } = useAuth();
	const { iam } = useCapabilities();

	useEffect(() => {
		const mql = window.matchMedia(SMALL_SCREEN_QUERY);
		const handler = (e: MediaQueryListEvent) => {
			setSmall(e.matches);
			if (e.matches) {
				setCollapsed(true);
			} else {
				setCollapsed(manuallyCollapsed.current);
			}
		};
		mql.addEventListener("change", handler);
		return () => mql.removeEventListener("change", handler);
	}, []);

	const toggleCollapsed = () => {
		const next = !collapsed;
		setCollapsed(next);
		manuallyCollapsed.current = next;
		localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
	};

	/* A floating rail covers what you are navigating to, so it closes behind you. */
	const closeFloatingRail = (event: ReactMouseEvent<HTMLAnchorElement>) => {
		const opensElsewhere = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
		if (small && !opensElsewhere) {
			setCollapsed(true);
		}
	};

	const activePage =
		location.pathname === "/"
			? "/"
			: (NAV_ITEMS.find((n) => !n.end && location.pathname.startsWith(n.key))?.key ?? null);

	return (
		<>
			{scrimShown && (
				<button
					type="button"
					className="scrim-in"
					aria-label="Close sidebar"
					onClick={toggleCollapsed}
					style={{
						position: "fixed",
						inset: 0,
						zIndex: 40,
						border: "none",
						padding: 0,
						cursor: "pointer",
						background: "rgba(23,23,26,0.34)",
					}}
				/>
			)}
			{/* Holds the rail's place in the flow while the rail floats above it. */}
			{floating && <div aria-hidden="true" style={{ width: 52, flexShrink: 0 }} />}
			<aside
				style={{
					width: collapsed ? 52 : 192,
					display: "flex",
					flexDirection: "column",
					height: "100vh",
					background: "var(--s1)",
					borderRight: "1px solid var(--b0)",
					zIndex: floating ? 41 : 1,
					transition: "width 200ms ease",
					flexShrink: 0,
					...(floating ? { position: "fixed" as const, top: 0, left: 0 } : null),
					...(scrimShown ? { boxShadow: "0 0 40px -8px var(--shadow)" } : null),
				}}
			>
				{/* Logo row */}
				<div
					style={{
						display: "flex",
						alignItems: "center",
						padding: collapsed ? "24px 0 14px" : "24px 12px 14px",
						minHeight: 52,
						justifyContent: collapsed ? "center" : "flex-start",
						gap: 8,
					}}
				>
					<Link to="/" style={{ display: "flex", alignItems: "center", gap: 8, textDecoration: "none", flexShrink: 0 }}>
						<LogoMark />
						{!collapsed && (
							<span style={{ color: "var(--t0)", fontWeight: 800, fontSize: 19, letterSpacing: "-0.04em" }}>aiki</span>
						)}
					</Link>
				</div>

				{/* Org & Namespace Switchers */}
				{iam.dashboard && (
					<div style={{ padding: collapsed ? "0 6px 10px" : "0 8px 10px" }}>
						<OrgSwitcher collapsed={collapsed} />
						<NamespaceSwitcher collapsed={collapsed} />
					</div>
				)}

				{/* Navigation */}
				<nav
					style={{ flex: 1, padding: collapsed ? "0 6px" : "0 8px", display: "flex", flexDirection: "column", gap: 2 }}
				>
					{NAV_ITEMS.map(({ key, label, icon }) => (
						<NavButton
							key={key}
							icon={icon}
							label={label}
							primary
							active={activePage === key}
							collapsed={collapsed}
							to={key}
							onClick={closeFloatingRail}
						/>
					))}
				</nav>

				{/* Bottom section */}
				<div
					style={{ padding: collapsed ? "0 6px 12px" : "0 8px 12px", display: "flex", flexDirection: "column", gap: 2 }}
				>
					{iam.dashboard && (
						<NavButton
							icon="settings"
							label="Settings"
							active={location.pathname.startsWith("/settings")}
							collapsed={collapsed}
							to="/settings"
							onClick={closeFloatingRail}
						/>
					)}

					<ThemeToggle collapsed={collapsed} />

					{/* Collapse toggle — uses same layout as NavButton for alignment */}
					<CollapseButton collapsed={collapsed} onClick={toggleCollapsed} />

					{/* User menu */}
					<UserMenu
						collapsed={collapsed}
						user={user}
						onSignOut={async () => {
							await signOut();
							navigate("/sign-in");
						}}
					/>
				</div>
			</aside>
		</>
	);
}

// --- Logo ---

function LogoMark() {
	return (
		<svg viewBox="0 0 100 100" style={{ width: 24, height: 24, flexShrink: 0 }}>
			<defs>
				<linearGradient id="sidebarLogoGrad" x1="0%" y1="0%" x2="100%" y2="100%">
					<stop offset="0%" stopColor="#667eea" />
					<stop offset="50%" stopColor="#764ba2" />
					<stop offset="100%" stopColor="#f093fb" />
				</linearGradient>
			</defs>
			<g transform="translate(-11.25, 0)">
				<path
					d="M50 5 A45 45 0 0 1 50 95 A22.5 22.5 0 0 1 50 50 A22.5 22.5 0 0 0 50 5 Z"
					fill="url(#sidebarLogoGrad)"
				/>
				<circle cx="50" cy="72.5" r="9" fill="var(--s1)" />
			</g>
		</svg>
	);
}

// --- Nav Button ---

function NavButton({
	icon,
	label,
	active,
	collapsed,
	primary = false,
	to,
	onClick,
}: {
	icon: IconName;
	label: string;
	active: boolean;
	collapsed: boolean;
	/** The rail's main destinations carry more weight than the utility rows below them. */
	primary?: boolean;
	to: string;
	onClick: (event: ReactMouseEvent<HTMLAnchorElement>) => void;
}) {
	const [hovered, setHovered] = useState(false);

	const bg = active ? "var(--accent-tint)" : hovered ? "var(--hover)" : "transparent";
	const color = active ? "var(--accent-ink)" : hovered ? "var(--t0)" : "var(--t3)";

	return (
		<Link
			to={to}
			onClick={onClick}
			title={collapsed ? label : undefined}
			onMouseEnter={() => setHovered(true)}
			onMouseLeave={() => setHovered(false)}
			style={{
				boxSizing: "border-box",
				width: "100%",
				display: "flex",
				alignItems: "center",
				justifyContent: collapsed ? "center" : "flex-start",
				gap: 8,
				padding: collapsed ? "8px 0" : "8px 10px",
				borderRadius: "var(--r-control)",
				background: bg,
				border: "1px solid",
				borderColor: active ? "var(--accent-tint-border)" : "transparent",
				cursor: "pointer",
				color,
				fontFamily: "var(--sans)",
				fontSize: 13,
				fontWeight: primary ? 700 : 600,
				letterSpacing: "-0.012em",
				textDecoration: "none",
				transition: "background .14s ease, color .14s ease, border-color .14s ease",
			}}
		>
			<span
				style={{
					opacity: active ? 1 : 0.75,
					lineHeight: 1,
					flexShrink: 0,
					width: 16,
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
				}}
			>
				<NavIcon name={icon} />
			</span>
			{!collapsed && <span>{label}</span>}
		</Link>
	);
}

// --- Theme Toggle ---

const themeCycle: Record<ThemePreference, ThemePreference> = {
	system: "light",
	light: "dark",
	dark: "system",
};

const themeLabels: Record<ThemePreference, string> = {
	system: "System theme",
	light: "Light mode",
	dark: "Dark mode",
};

function ThemeToggle({ collapsed }: { collapsed: boolean }) {
	const { preference, setPreference } = useTheme();
	const [hovered, setHovered] = useState(false);

	return (
		<button
			type="button"
			onClick={() => setPreference(themeCycle[preference])}
			title={collapsed ? themeLabels[preference] : undefined}
			onMouseEnter={() => setHovered(true)}
			onMouseLeave={() => setHovered(false)}
			style={{
				width: "100%",
				display: "flex",
				alignItems: "center",
				justifyContent: collapsed ? "center" : "flex-start",
				gap: 8,
				padding: collapsed ? "8px 0" : "8px 10px",
				borderRadius: "var(--r-control)",
				background: hovered ? "var(--hover)" : "transparent",
				border: "1px solid transparent",
				cursor: "pointer",
				color: hovered ? "var(--t0)" : "var(--t3)",
				fontFamily: "var(--sans)",
				fontSize: 13,
				fontWeight: 600,
				letterSpacing: "-0.008em",
				transition: "background .14s ease, color .14s ease",
			}}
		>
			<span
				style={{
					opacity: 0.75,
					lineHeight: 1,
					flexShrink: 0,
					width: 16,
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
				}}
			>
				{preference === "light" ? (
					<svg
						width="16"
						height="16"
						viewBox="0 0 16 16"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.3"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<circle cx="8" cy="8" r="3" />
						<line x1="8" y1="1.5" x2="8" y2="3" />
						<line x1="8" y1="13" x2="8" y2="14.5" />
						<line x1="2.4" y1="2.4" x2="3.5" y2="3.5" />
						<line x1="12.5" y1="12.5" x2="13.6" y2="13.6" />
						<line x1="1.5" y1="8" x2="3" y2="8" />
						<line x1="13" y1="8" x2="14.5" y2="8" />
						<line x1="2.4" y1="13.6" x2="3.5" y2="12.5" />
						<line x1="12.5" y1="3.5" x2="13.6" y2="2.4" />
					</svg>
				) : preference === "dark" ? (
					<svg
						width="16"
						height="16"
						viewBox="0 0 16 16"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.3"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<path d="M13.5 9.2A5.5 5.5 0 1 1 6.8 2.5 4.3 4.3 0 0 0 13.5 9.2Z" />
					</svg>
				) : (
					<svg
						width="16"
						height="16"
						viewBox="0 0 16 16"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.3"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<rect x="1.75" y="2.75" width="12.5" height="8.5" rx="1.5" />
						<line x1="5.5" y1="14" x2="10.5" y2="14" />
						<line x1="8" y1="11.25" x2="8" y2="14" />
					</svg>
				)}
			</span>
			{!collapsed && <span>{themeLabels[preference]}</span>}
		</button>
	);
}

// --- Collapse Button (same layout as NavButton for alignment) ---

function CollapseButton({ collapsed, onClick }: { collapsed: boolean; onClick: () => void }) {
	const [hovered, setHovered] = useState(false);

	return (
		<button
			type="button"
			onClick={onClick}
			title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
			onMouseEnter={() => setHovered(true)}
			onMouseLeave={() => setHovered(false)}
			style={{
				width: "100%",
				display: "flex",
				alignItems: "center",
				justifyContent: collapsed ? "center" : "flex-start",
				gap: 8,
				padding: collapsed ? "8px 0" : "8px 10px",
				borderRadius: "var(--r-control)",
				background: hovered ? "var(--hover)" : "transparent",
				border: "1px solid transparent",
				cursor: "pointer",
				color: hovered ? "var(--t0)" : "var(--t3)",
				fontFamily: "var(--sans)",
				fontSize: 13,
				fontWeight: 600,
				letterSpacing: "-0.008em",
				transition: "background .14s ease, color .14s ease",
			}}
		>
			<span
				style={{
					opacity: 0.75,
					lineHeight: 1,
					flexShrink: 0,
					width: 16,
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
				}}
			>
				<svg
					width="16"
					height="16"
					viewBox="0 0 16 16"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.5"
					strokeLinecap="round"
					strokeLinejoin="round"
				>
					<path d="M6 3 H3.5 Q2 3 2 4.5 V11.5 Q2 13 3.5 13 H6 Z" fill="currentColor" stroke="none" opacity="0.35" />
					<rect x="2" y="3" width="12" height="10" rx="1.5" />
					<line x1="6" y1="3" x2="6" y2="13" />
					{collapsed ? <polyline points="9 5.8 11 8 9 10.2" /> : <polyline points="11 5.8 9 8 11 10.2" />}
				</svg>
			</span>
			{!collapsed && <span>Collapse</span>}
		</button>
	);
}

// --- Sign Out Button ---

function UserMenu({
	collapsed,
	user,
	onSignOut,
}: {
	collapsed: boolean;
	user: { name: string; email: string } | null;
	onSignOut: () => void;
}) {
	const [isOpen, setIsOpen] = useState(false);
	const [hovered, setHovered] = useState(false);
	const ref = useRef<HTMLDivElement>(null);

	useClickOutside(ref, () => setIsOpen(false));

	if (!user) return null;

	const initials = user.name
		.split(" ")
		.map((n) => n[0])
		.join("")
		.toUpperCase()
		.slice(0, 2);

	return (
		<div ref={ref} style={{ position: "relative" }}>
			<button
				type="button"
				onClick={() => setIsOpen(!isOpen)}
				title={collapsed ? user.name : undefined}
				onMouseEnter={() => setHovered(true)}
				onMouseLeave={() => setHovered(false)}
				style={{
					width: "100%",
					display: "flex",
					alignItems: "center",
					justifyContent: collapsed ? "center" : "flex-start",
					gap: 8,
					padding: collapsed ? "8px 0" : "8px 10px",
					borderRadius: "var(--r-control)",
					background: isOpen ? "var(--s2)" : hovered ? "var(--hover)" : "transparent",
					border: "1px solid transparent",
					cursor: "pointer",
					color: isOpen || hovered ? "var(--t0)" : "var(--t3)",
					fontFamily: "var(--sans)",
					fontSize: 13,
					fontWeight: 600,
					letterSpacing: "-0.008em",
					transition: "background .14s ease, color .14s ease",
				}}
			>
				<span
					style={{
						fontSize: 16,
						lineHeight: 1,
						flexShrink: 0,
						width: 16,
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
					}}
				>
					<span
						style={{
							width: 14,
							height: 14,
							borderRadius: "50%",
							background: "var(--accent)",
							display: "flex",
							alignItems: "center",
							justifyContent: "center",
							fontSize: 7,
							fontWeight: 700,
							color: "#fff",
						}}
					>
						{initials}
					</span>
				</span>
				{!collapsed && (
					<span
						style={{ flex: 1, textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
					>
						{user.name}
					</span>
				)}
			</button>

			{isOpen && (
				<div
					style={{
						position: "absolute",
						bottom: "calc(100% + 4px)",
						left: 0,
						width: 200,
						background: "var(--s2)",
						border: "1px solid var(--b0)",
						borderRadius: "var(--r-control)",
						boxShadow: "0 8px 24px var(--shadow)",
						zIndex: 50,
						paddingBlock: 4,
					}}
				>
					{/* User info */}
					<div style={{ padding: "8px 12px", borderBottom: "1px solid var(--b0)" }}>
						<div
							style={{
								fontSize: 12,
								fontWeight: 600,
								color: "var(--t0)",
								overflow: "hidden",
								textOverflow: "ellipsis",
								whiteSpace: "nowrap",
							}}
						>
							{user.name}
						</div>
						<div
							style={{
								fontSize: 11,
								color: "var(--t3)",
								overflow: "hidden",
								textOverflow: "ellipsis",
								whiteSpace: "nowrap",
								marginTop: 2,
							}}
						>
							{user.email}
						</div>
					</div>

					{/* Sign out action */}
					<DropdownItem
						selected={false}
						onClick={() => {
							setIsOpen(false);
							onSignOut();
						}}
					>
						<span style={{ color: "var(--accent-red)" }}>Sign out</span>
					</DropdownItem>
				</div>
			)}
		</div>
	);
}

// --- Org Switcher ---

function OrgSwitcher({ collapsed }: { collapsed: boolean }) {
	const { organizations, activeOrganization, setActiveOrganization } = useAuth();
	const navigate = useNavigate();
	const [isOpen, setIsOpen] = useState(false);
	const ref = useRef<HTMLDivElement>(null);

	useClickOutside(ref, () => setIsOpen(false));

	if (!activeOrganization) return null;

	const initial = activeOrganization.name.charAt(0).toUpperCase();

	return (
		<div ref={ref} style={{ position: "relative", marginBottom: 2 }}>
			<button
				type="button"
				onClick={() => setIsOpen(!isOpen)}
				title={collapsed ? activeOrganization.name : undefined}
				style={{
					width: "100%",
					display: "flex",
					alignItems: "center",
					justifyContent: collapsed ? "center" : "flex-start",
					gap: 8,
					padding: "7px 9px",
					borderRadius: "var(--r-control)",
					background: "var(--s2)",
					border: "1px solid transparent",
					cursor: "pointer",
					fontFamily: "inherit",
					transition: "background-color .14s ease",
				}}
				onMouseEnter={(e) => {
					e.currentTarget.style.background = "var(--s3)";
				}}
				onMouseLeave={(e) => {
					e.currentTarget.style.background = "var(--s2)";
				}}
			>
				<span
					style={{
						width: 20,
						height: 20,
						borderRadius: "var(--r-chip)",
						background: "var(--accent-tint)",
						color: "var(--accent-ink)",
						fontSize: 10,
						fontWeight: 700,
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
						flexShrink: 0,
					}}
				>
					{initial}
				</span>
				{!collapsed && (
					<span style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
						<span
							style={{
								display: "block",
								fontSize: 12,
								fontWeight: 600,
								color: "var(--t0)",
								overflow: "hidden",
								textOverflow: "ellipsis",
								whiteSpace: "nowrap",
							}}
						>
							{activeOrganization.name}
						</span>
						<span style={{ display: "block", fontSize: 10, color: "var(--t3)" }}>Organization</span>
					</span>
				)}
				{!collapsed && <DropdownChevron />}
			</button>

			{isOpen && (
				<Dropdown>
					<DropdownLabel>Organization</DropdownLabel>
					{organizations.map((org) => (
						<DropdownItem
							key={org.id}
							selected={org.id === activeOrganization.id}
							onClick={async () => {
								await setActiveOrganization(org);
								setIsOpen(false);
							}}
						>
							{org.name}
						</DropdownItem>
					))}
					<DropdownDivider />
					<DropdownItem
						selected={false}
						onClick={() => {
							setIsOpen(false);
							navigate("/settings/organization?create=org");
						}}
					>
						<span style={{ color: "var(--t2)" }}>+ New organization</span>
					</DropdownItem>
				</Dropdown>
			)}
		</div>
	);
}

// --- Namespace Switcher ---

function NamespaceSwitcher({ collapsed }: { collapsed: boolean }) {
	const { namespaces, activeNamespace, setActiveNamespace } = useAuth();
	const [isOpen, setIsOpen] = useState(false);
	const ref = useRef<HTMLDivElement>(null);

	useClickOutside(ref, () => setIsOpen(false));

	if (!activeNamespace) return null;

	const dotColor = getNamespaceDotColor(activeNamespace.name);

	return (
		<div ref={ref} style={{ position: "relative" }}>
			<button
				type="button"
				onClick={() => setIsOpen(!isOpen)}
				title={collapsed ? activeNamespace.name : undefined}
				style={{
					width: "100%",
					display: "flex",
					alignItems: "center",
					justifyContent: collapsed ? "center" : "flex-start",
					gap: 8,
					padding: "7px 9px",
					borderRadius: "var(--r-control)",
					background: "var(--s2)",
					border: "1px solid transparent",
					cursor: "pointer",
					fontFamily: "inherit",
					transition: "background-color .14s ease",
				}}
				onMouseEnter={(e) => {
					e.currentTarget.style.background = "var(--s3)";
				}}
				onMouseLeave={(e) => {
					e.currentTarget.style.background = "var(--s2)";
				}}
			>
				<span
					style={{
						width: 8,
						height: 8,
						borderRadius: "50%",
						background: dotColor,
						flexShrink: 0,
						display: "inline-block",
					}}
				/>
				{!collapsed && (
					<>
						<span
							style={{
								flex: 1,
								fontSize: 12,
								fontFamily: "var(--mono)",
								color: "var(--t1)",
								overflow: "hidden",
								textOverflow: "ellipsis",
								whiteSpace: "nowrap",
								textAlign: "left",
							}}
						>
							{activeNamespace.name}
						</span>
						<DropdownChevron />
					</>
				)}
			</button>

			{isOpen && (
				<Dropdown>
					<DropdownLabel>Namespace</DropdownLabel>
					{namespaces.map((ns) => (
						<DropdownItem
							key={ns.id}
							selected={ns.id === activeNamespace.id}
							onClick={async () => {
								await setActiveNamespace(ns);
								setIsOpen(false);
							}}
						>
							<span style={{ display: "flex", alignItems: "center", gap: 6 }}>
								<span
									style={{
										width: 7,
										height: 7,
										borderRadius: "50%",
										background: getNamespaceDotColor(ns.name),
										flexShrink: 0,
									}}
								/>
								<span style={{ fontFamily: "var(--mono)" }}>{ns.name}</span>
							</span>
						</DropdownItem>
					))}
				</Dropdown>
			)}
		</div>
	);
}

// --- Shared components ---

function DropdownChevron() {
	return (
		<svg
			width="12"
			height="12"
			viewBox="0 0 12 12"
			fill="none"
			stroke="var(--t3)"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			style={{ flexShrink: 0 }}
		>
			<polyline points="3 4.5 6 7.5 9 4.5" />
		</svg>
	);
}

function DropdownDivider() {
	return <div style={{ height: 1, background: "var(--b0)", margin: "4px 0" }} />;
}

function DropdownLabel({ children }: { children: React.ReactNode }) {
	return (
		<div
			style={{
				padding: "6px 10px 4px",
				fontSize: 10,
				color: "var(--t3)",
				fontWeight: 600,
				textTransform: "uppercase",
				letterSpacing: "0.06em",
			}}
		>
			{children}
		</div>
	);
}

function Dropdown({ children }: { children: React.ReactNode }) {
	return (
		<div
			style={{
				position: "absolute",
				top: "calc(100% + 4px)",
				left: 0,
				width: 200,
				background: "var(--s2)",
				border: "1px solid var(--b0)",
				borderRadius: "var(--r-control)",
				boxShadow: "0 8px 24px var(--shadow)",
				zIndex: 50,
				paddingBlock: 4,
				maxHeight: 260,
				overflowY: "auto",
			}}
		>
			{children}
		</div>
	);
}

function DropdownItem({
	children,
	selected,
	onClick,
}: {
	children: React.ReactNode;
	selected: boolean;
	onClick: () => void;
}) {
	const [hovered, setHovered] = useState(false);

	return (
		<button
			type="button"
			onClick={onClick}
			onMouseEnter={() => setHovered(true)}
			onMouseLeave={() => setHovered(false)}
			style={{
				width: "calc(100% - 8px)",
				margin: "0 4px",
				display: "block",
				padding: "5px 8px",
				textAlign: "left",
				fontSize: 13,
				borderRadius: "var(--r-chip)",
				border: "none",
				cursor: "pointer",
				fontFamily: "inherit",
				background: selected ? "var(--accent-tint)" : hovered ? "var(--hover)" : "transparent",
				color: selected ? "var(--accent-ink)" : "var(--t1)",
				transition: "background 100ms, color 100ms",
			}}
		>
			{children}
		</button>
	);
}

// --- Helpers ---

function useClickOutside(ref: React.RefObject<HTMLDivElement | null>, handler: () => void) {
	const savedHandler = useRef(handler);
	savedHandler.current = handler;

	useEffect(() => {
		const listener = (e: MouseEvent) => {
			if (ref.current && !ref.current.contains(e.target as Node)) {
				savedHandler.current();
			}
		};
		document.addEventListener("mousedown", listener);
		return () => document.removeEventListener("mousedown", listener);
	}, [ref]);
}
