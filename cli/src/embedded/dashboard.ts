import { base64ToBytes, bytesToBase64 } from "@aikirun/lib/bytes";

export interface EmbeddedDashboardAsset {
	contentType: string;
	encoding: "utf8" | "base64";
	body: string;
}

export type EmbeddedDashboardData = {
	version: "1";
	data: Record<string, EmbeddedDashboardAsset>;
};

const STRICT_UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function packDashboardAsset(bytes: Uint8Array, contentType: string): EmbeddedDashboardAsset {
	try {
		return { contentType, encoding: "utf8", body: STRICT_UTF8_DECODER.decode(bytes) };
	} catch {
		return { contentType, encoding: "base64", body: bytesToBase64(bytes) };
	}
}

export function unpackDashboardAsset(asset: EmbeddedDashboardAsset): string | Uint8Array<ArrayBuffer> {
	return asset.encoding === "base64" ? new Uint8Array(base64ToBytes(asset.body)) : asset.body;
}
