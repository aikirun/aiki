import { defineConfig, defineDocs } from "fumadocs-mdx/config";

import { codeTheme } from "./lib/code-theme";
import { remarkDocsLinks } from "./lib/remark-docs-links";
import { remarkHideBindings } from "./lib/remark-hide-bindings";

export const docs = defineDocs({
	dir: "content/docs",
	docs: {
		postprocess: {
			includeProcessedMarkdown: true,
		},
	},
});

export default defineConfig({
	mdxOptions: {
		rehypeCodeOptions: { themes: { light: codeTheme, dark: codeTheme } },
		remarkNpmOptions: { persist: { id: "package-manager" } },
		remarkPlugins: (plugins) => [...plugins, remarkDocsLinks, remarkHideBindings],
	},
});
