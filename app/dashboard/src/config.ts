export type AikiServerUrlSource = "injected" | "build" | "dev" | "origin";

function resolveAikiServerUrl(): { url: string; source: AikiServerUrlSource } {
	if (window.__AIKI_SERVER_URL__) {
		return { url: window.__AIKI_SERVER_URL__, source: "injected" };
	}
	if (import.meta.env.VITE_AIKI_SERVER_URL) {
		return { url: import.meta.env.VITE_AIKI_SERVER_URL, source: "build" };
	}
	if (import.meta.env.DEV) {
		return { url: "http://localhost:9850", source: "dev" };
	}
	return { url: window.location.origin, source: "origin" };
}

const aikiServerUrl = resolveAikiServerUrl();

export const AIKI_SERVER_URL = aikiServerUrl.url;
export const AIKI_SERVER_URL_SOURCE = aikiServerUrl.source;
