import { describe, expect, test } from "vitest";

import { createDashboardFetchHandler, dashboardAddressToOpen } from "./serve";
import type { EmbeddedDashboardAsset } from "../embedded/dashboard";

const INDEX_HTML = '<html><head><title>Aiki</title><script type="module" src="/assets/app.js"></script></head></html>';

const ASSETS_BY_PATH: Record<string, EmbeddedDashboardAsset> = {
	"/index.html": { contentType: "text/html;charset=utf-8", encoding: "utf8", body: INDEX_HTML },
	"/assets/app.js": { contentType: "text/javascript;charset=utf-8", encoding: "utf8", body: "render();" },
	"/logo.png": { contentType: "image/png", encoding: "base64", body: "iVBORw==" },
};

const INJECTED_INDEX_HTML =
	"<html><head><title>Aiki</title>" +
	'<script>window.__AIKI_SERVER_URL__ = "https://aiki.acme.com";</script>' +
	'<script type="module" src="/assets/app.js"></script></head></html>';

function get(path: string, serverBaseUrl = "https://aiki.acme.com") {
	const handler = createDashboardFetchHandler({ assetsByPath: ASSETS_BY_PATH, serverBaseUrl });
	return handler(new Request(`http://127.0.0.1:9851${path}`));
}

describe("createDashboardFetchHandler", () => {
	test("serves an asset under the content type it was packed with", async () => {
		const response = get("/assets/app.js");

		expect(response.headers.get("Content-Type")).toBe("text/javascript;charset=utf-8");
		expect(await response.text()).toBe("render();");
	});

	test("serves a base64 asset as its original bytes", async () => {
		const response = get("/logo.png");

		expect(response.headers.get("Content-Type")).toBe("image/png");
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
	});

	test("writes the server address into index.html ahead of the page's first script", async () => {
		const response = get("/");

		expect(response.headers.get("Content-Type")).toBe("text/html;charset=utf-8");
		expect(await response.text()).toBe(INJECTED_INDEX_HTML);
	});

	test("serves the same page for /index.html", async () => {
		expect(await get("/index.html").text()).toBe(INJECTED_INDEX_HTML);
	});

	test("serves the page for a path that names no asset, so the dashboard can route it", async () => {
		const response = get("/workflows/payments");

		expect(response.headers.get("Content-Type")).toBe("text/html;charset=utf-8");
		expect(await response.text()).toBe(INJECTED_INDEX_HTML);
	});

	test("escapes the server address so that it cannot close the script element", async () => {
		const html = await get("/", "https://aiki.acme.com/</script>").text();

		expect(html).toContain('window.__AIKI_SERVER_URL__ = "https://aiki.acme.com/\\u003c/script>";');
	});
});

describe("dashboardAddressToOpen", () => {
	test("names localhost for a host that localhost reaches", () => {
		for (const host of ["127.0.0.1", "0.0.0.0", "::1", "::", "localhost"]) {
			expect(dashboardAddressToOpen(host, 9851)).toBe("http://localhost:9851");
		}
	});

	test("names any other host as it was given", () => {
		expect(dashboardAddressToOpen("192.168.1.20", 9851)).toBe("http://192.168.1.20:9851");
	});

	test("puts an IPv6 address in brackets", () => {
		expect(dashboardAddressToOpen("fd00::20", 9851)).toBe("http://[fd00::20]:9851");
	});
});
