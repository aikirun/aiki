import { replaceSource } from "fumadocs-core/mdx-plugins/stringifier";

/**
 * Code pulled into the docs with `<include>` is the real file, so a line can keep a value that only
 * code outside the excerpt uses, such as the handle a shutdown handler stops. A line that ends with
 * `// [!docs hide-binding]` shows in the docs without its `const name =` (or `let`, `var`) and
 * without the marker:
 *
 *   const workerHandle = aikiWorker.start(aikiClient); // [!docs hide-binding]
 *   → aikiWorker.start(aikiClient);
 *
 * `@aikirun/create` strips the same marker from the files it writes.
 */

type MarkdownFile = Parameters<typeof replaceSource>[0];
type MarkdownNode = Parameters<typeof replaceSource>[1];

const HIDE_BINDING_MARKER = /\s*\/\/ \[!docs hide-binding\]\s*$/;
const BINDING = /^(\s*)(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*/;

function hideBindings(code: string): string {
	return code
		.split("\n")
		.map((line) =>
			HIDE_BINDING_MARKER.test(line) ? line.replace(HIDE_BINDING_MARKER, "").replace(BINDING, "$1") : line
		)
		.join("\n");
}

export function remarkHideBindings() {
	return (tree: MarkdownNode, file: MarkdownFile): void => {
		const walk = (node: MarkdownNode): void => {
			if (node.type === "code") {
				const value = hideBindings(node.value);
				if (value !== node.value) {
					node.value = value;
					// The Markdown copy of the page is built from the authored source, so it needs the edit too.
					let fence = "```";
					while (value.includes(fence)) {
						fence += "`";
					}
					const info = [node.lang, node.meta].filter(Boolean).join(" ");
					replaceSource(file, node, `${fence}${info}\n${value}\n${fence}`);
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
