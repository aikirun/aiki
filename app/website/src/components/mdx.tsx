import { Accordion, Accordions } from "fumadocs-ui/components/accordion";
import { CodeBlockTabs } from "fumadocs-ui/components/codeblock";
import { Tab, Tabs } from "fumadocs-ui/components/tabs";
import defaultMdxComponents from "fumadocs-ui/mdx";
import type { MDXComponents } from "mdx/types";
import type { ComponentProps } from "react";

import { Architecture } from "@/components/architecture";
import { LlmText } from "@/components/llm-text";

// The class names hook these into the tab styles in app.css.
function DocsTabs(props: ComponentProps<typeof Tabs>) {
	return <Tabs {...props} className="docs-tabs" />;
}

function DocsCodeBlockTabs(props: ComponentProps<typeof CodeBlockTabs>) {
	return <CodeBlockTabs {...props} className="docs-code-tabs" />;
}

export function getMDXComponents(components?: MDXComponents) {
	return {
		...defaultMdxComponents,
		Accordion,
		Accordions,
		Tab,
		Tabs: DocsTabs,
		CodeBlockTabs: DocsCodeBlockTabs,
		Architecture,
		LlmText,
		...components,
	} satisfies MDXComponents;
}

export const useMDXComponents = getMDXComponents;

declare global {
	type MDXProvidedComponents = ReturnType<typeof getMDXComponents>;
}
