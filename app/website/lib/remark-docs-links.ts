import path from "node:path";
import { replaceSource } from "fumadocs-core/mdx-plugins/stringifier";

/**
 * Docs are authored with GitHub-native links: relative paths to the actual
 * `.md`/`.mdx` files, and relative paths into `public/` for assets. GitHub's
 * file browser resolves those directly. This remark plugin runs at build time
 * and rewrites them into the website's URLs:
 *   - relative `./installation.md` / `../core-concepts/workflows.md`  → `/docs/...` routes
 *   - relative `../../public/assets/logo.svg`                         → `/assets/logo.svg`
 * Absolute (`/docs/...`, `http…`) and anchor-only (`#…`) links are left alone.
 * The Markdown copy of each page, served to agents, gets the same URLs.
 */

const DOCS_MARKER = `${path.sep}content${path.sep}docs${path.sep}`;

type MarkdownFile = Parameters<typeof replaceSource>[0];
type MarkdownNode = Parameters<typeof replaceSource>[1];

function isExternalOrAbsolute(url: string): boolean {
	return /^[a-z]+:/i.test(url) || url.startsWith("//") || url.startsWith("/") || url.startsWith("#");
}

// The Markdown copy of a page is built from the authored source, not from the tree, so a changed URL
// has to be swapped in that source too.
function replaceUrlInSource(file: MarkdownFile, node: MarkdownNode, url: string, replacement: string): void {
	replaceSource(file, node, (s) => {
		const text = s.stringify(node);
		const index = text.lastIndexOf(url);
		return index === -1 ? text : text.slice(0, index) + replacement + text.slice(index + url.length);
	});
}

export function remarkDocsLinks() {
	return (tree: MarkdownNode, file: MarkdownFile): void => {
		const rawPath = file.path ?? file.history?.[file.history.length - 1];
		if (!rawPath) {
			return;
		}
		const filePath = path.isAbsolute(rawPath) ? rawPath : path.resolve(file.cwd ?? process.cwd(), rawPath);
		const markerIndex = filePath.indexOf(DOCS_MARKER);
		if (markerIndex === -1) {
			return;
		}
		const websiteRoot = filePath.slice(0, markerIndex);
		const docsRoot = path.join(websiteRoot, "content", "docs");
		const publicDir = path.join(websiteRoot, "public");
		const fileDir = path.dirname(filePath);

		const toRoute = (url: string): string | null => {
			if (isExternalOrAbsolute(url)) {
				return null;
			}
			const hashIndex = url.indexOf("#");
			const anchor = hashIndex === -1 ? "" : url.slice(hashIndex);
			const target = hashIndex === -1 ? url : url.slice(0, hashIndex);
			if (!/\.(md|mdx)$/i.test(target)) {
				return null;
			}
			const absolute = path.resolve(fileDir, target);
			let relative = path.relative(docsRoot, absolute).split(path.sep).join("/");
			relative = relative.replace(/\.(md|mdx)$/i, "").replace(/(^|\/)index$/i, "");
			const route = relative ? `/docs/${relative}` : "/docs";
			return route + anchor;
		};

		const toAssetPath = (url: string): string | null => {
			if (isExternalOrAbsolute(url)) {
				return null;
			}
			const absolute = path.resolve(fileDir, url);
			if (!absolute.startsWith(publicDir + path.sep)) {
				return null;
			}
			return `/${path.relative(publicDir, absolute).split(path.sep).join("/")}`;
		};

		const walk = (node: MarkdownNode): void => {
			if (node.type === "link") {
				const route = toRoute(node.url);
				if (route) {
					replaceUrlInSource(file, node, node.url, route);
					node.url = route;
				}
			} else if (node.type === "image") {
				const asset = toAssetPath(node.url);
				if (asset) {
					replaceUrlInSource(file, node, node.url, asset);
					node.url = asset;
				}
			} else if ((node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") && node.name === "img") {
				for (const attribute of node.attributes) {
					if (attribute.type === "mdxJsxAttribute" && attribute.name === "src" && typeof attribute.value === "string") {
						const asset = toAssetPath(attribute.value);
						if (asset) {
							replaceUrlInSource(file, node, attribute.value, asset);
							attribute.value = asset;
						}
					}
				}
			}
			if ("children" in node) {
				for (const child of node.children) {
					walk(child);
				}
			}
		};
		walk(tree);
	};
}

export default remarkDocsLinks;
