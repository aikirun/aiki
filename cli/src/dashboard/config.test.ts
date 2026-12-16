import { describe, expect, test } from "vitest";

import { loadDashboardConfig } from "./config";

describe("loadDashboardConfig", () => {
	test("listens on the loopback address and points at the local server when nothing is set", () => {
		expect(loadDashboardConfig({})).toEqual({
			host: "127.0.0.1",
			port: 9851,
			serverBaseUrl: "http://localhost:9850",
		});
	});

	test("reads the listen address, port and server address from the environment", () => {
		expect(
			loadDashboardConfig({
				AIKI_DASHBOARD_HOST: "0.0.0.0",
				AIKI_DASHBOARD_PORT: "8080",
				AIKI_SERVER_BASE_URL: "https://aiki.acme.com",
			})
		).toEqual({
			host: "0.0.0.0",
			port: 8080,
			serverBaseUrl: "https://aiki.acme.com",
		});
	});

	test("strips a trailing slash from the server address", () => {
		expect(loadDashboardConfig({ AIKI_SERVER_BASE_URL: "https://aiki.acme.com/" }).serverBaseUrl).toBe(
			"https://aiki.acme.com"
		);
		expect(loadDashboardConfig({ AIKI_SERVER_BASE_URL: "https://acme.com/aiki/" }).serverBaseUrl).toBe(
			"https://acme.com/aiki"
		);
	});

	for (const serverBaseUrl of ["aiki.acme.com", "localhost:9850", "ftp://aiki.acme.com", ""]) {
		test(`refuses the server address "${serverBaseUrl}", which does not begin with http:// or https://`, () => {
			expect(() => loadDashboardConfig({ AIKI_SERVER_BASE_URL: serverBaseUrl })).toThrow("AIKI_SERVER_BASE_URL");
		});
	}

	for (const port of ["http", "0", "-1", ""]) {
		test(`refuses the port "${port}"`, () => {
			expect(() => loadDashboardConfig({ AIKI_DASHBOARD_PORT: port })).toThrow("AIKI_DASHBOARD_PORT");
		});
	}

	test("refuses an empty listen address", () => {
		expect(() => loadDashboardConfig({ AIKI_DASHBOARD_HOST: "" })).toThrow("AIKI_DASHBOARD_HOST");
	});
});
