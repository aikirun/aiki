import { defineConfig, defineDocs } from "fumadocs-mdx/config";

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
		remarkNpmOptions: { persist: { id: "package-manager" } },
		remarkPlugins: (plugins) => [...plugins, remarkDocsLinks, remarkHideBindings],
	},
});
