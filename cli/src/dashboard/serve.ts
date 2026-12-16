import process from "node:process";
import type { Logger } from "@aikirun/lib/logger";

import type { DashboardConfig } from "./config";
import { type EmbeddedDashboardAsset, unpackDashboardAsset } from "../embedded/dashboard";

export function createDashboardFetchHandler(params: {
	assetsByPath: Record<string, EmbeddedDashboardAsset>;
	serverBaseUrl: string;
}): (request: Request) => Response {
	const { "/index.html": indexAsset, ...otherAssetsByPath } = params.assetsByPath;
	if (indexAsset?.encoding !== "utf8") {
		throw new Error("the binary embeds no dashboard index.html");
	}
	const indexContentType = indexAsset.contentType;
	const indexHtml = injectServerUrl(indexAsset.body, params.serverBaseUrl);

	const otherAssetBodiesByPath = new Map<string, { contentType: string; body: string | Uint8Array<ArrayBuffer> }>();
	for (const [path, asset] of Object.entries(otherAssetsByPath)) {
		otherAssetBodiesByPath.set(path, { contentType: asset.contentType, body: unpackDashboardAsset(asset) });
	}

	return (request) => {
		const asset = otherAssetBodiesByPath.get(new URL(request.url).pathname);
		if (asset) {
			return new Response(asset.body, { headers: { "Content-Type": asset.contentType } });
		}
		return new Response(indexHtml, { headers: { "Content-Type": indexContentType } });
	};
}

function injectServerUrl(indexHtml: string, serverBaseUrl: string): string {
	const firstScriptIndex = indexHtml.indexOf("<script");
	if (firstScriptIndex === -1) {
		throw new Error("the binary's dashboard index.html has no script");
	}
	// "<" is escaped so that the value cannot close the script element.
	const serverUrlLiteral = JSON.stringify(serverBaseUrl).replaceAll("<", "\\u003c");
	const serverUrlScript = `<script>window.__AIKI_SERVER_URL__ = ${serverUrlLiteral};</script>`;
	return `${indexHtml.slice(0, firstScriptIndex)}${serverUrlScript}${indexHtml.slice(firstScriptIndex)}`;
}

export function startDashboard(params: {
	config: DashboardConfig;
	assetsByPath: Record<string, EmbeddedDashboardAsset>;
	logger: Logger;
}): void {
	const { config, logger, assetsByPath } = params;

	Bun.serve({
		hostname: config.host,
		port: config.port,
		fetch: createDashboardFetchHandler({ assetsByPath, serverBaseUrl: config.serverBaseUrl }),
	});

	// In the cli Docker image, aiki is the container's first process (process id 1).
	// Linux does not stop that process on SIGTERM or SIGINT unless it handles them,
	// so without these handlers `docker stop` waits 10 seconds and then kills it.
	const exit = () => process.exit(0);
	process.on("SIGTERM", exit);
	process.on("SIGINT", exit);

	logger.info(`Dashboard running on ${dashboardAddressToOpen(config.host, config.port)}`, {
		serverBaseUrl: config.serverBaseUrl,
	});
}

const HOSTS_REACHABLE_AS_LOCALHOST = new Set(["127.0.0.1", "0.0.0.0", "::1", "::", "localhost"]);

// The server's default CORS_ORIGINS allows only http://localhost:9851,
// and to the browser http://127.0.0.1:9851 is a different origin.
// So a dashboard that localhost reaches is named by localhost.
export function dashboardAddressToOpen(host: string, port: number): string {
	if (HOSTS_REACHABLE_AS_LOCALHOST.has(host)) {
		return `http://localhost:${port}`;
	}
	// An IPv6 address goes in brackets, so that its colons are not read as the port's.
	return host.includes(":") ? `http://[${host}]:${port}` : `http://${host}:${port}`;
}
