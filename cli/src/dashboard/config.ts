export interface DashboardConfig {
	host: string;
	port: number;
	serverBaseUrl: string;
}

export function loadDashboardConfig(env: Record<string, string | undefined>): DashboardConfig {
	return {
		host: parseHost(env.AIKI_DASHBOARD_HOST ?? "127.0.0.1"),
		port: parsePort(env.AIKI_DASHBOARD_PORT ?? "9851"),
		serverBaseUrl: parseServerBaseUrl(env.AIKI_SERVER_BASE_URL ?? "http://localhost:9850"),
	};
}

function parseHost(value: string): string {
	if (value.length === 0) {
		throw new Error("Invalid AIKI_DASHBOARD_HOST. Expected an address to listen on.");
	}
	return value;
}

function parsePort(value: string): number {
	const port = Number(value);
	if (!/^[0-9]+$/.test(value) || port === 0) {
		throw new Error(`Invalid AIKI_DASHBOARD_PORT "${value}". Expected a port number.`);
	}
	return port;
}

function parseServerBaseUrl(value: string): string {
	const url = URL.parse(value);
	if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
		throw new Error(`Invalid AIKI_SERVER_BASE_URL "${value}". Expected an address beginning with http:// or https://.`);
	}
	return url.href.replace(/\/+$/, "");
}
