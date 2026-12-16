import { describe, expect, test } from "vitest";

import { packDashboardAsset } from "./dashboard";

describe("packDashboardAsset", () => {
	test("stores a UTF-8 file as text", () => {
		expect(packDashboardAsset(new TextEncoder().encode("body{}"), "text/css;charset=utf-8")).toEqual({
			contentType: "text/css;charset=utf-8",
			encoding: "utf8",
			body: "body{}",
		});
	});

	test("keeps a UTF-8 file's byte order mark", () => {
		expect(packDashboardAsset(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]), "text/plain;charset=utf-8")).toEqual({
			contentType: "text/plain;charset=utf-8",
			encoding: "utf8",
			body: "﻿a",
		});
	});

	test("stores a file that is not UTF-8 as base64", () => {
		expect(packDashboardAsset(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), "image/png")).toEqual({
			contentType: "image/png",
			encoding: "base64",
			body: "iVBORw==",
		});
	});
});
