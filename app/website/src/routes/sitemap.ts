import { siteUrl } from "@/lib/shared";
import { source } from "@/lib/source";

export function loader() {
	// Docs paths end in a slash because the host redirects the slashless form to it.
	const paths = ["/"].concat(source.getPages().map((page) => `${page.url}/`));
	const entries = paths.map((path) => `\t<url><loc>${siteUrl}${path}</loc></url>`);

	return new Response(
		`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.join("\n")}
</urlset>
`,
		{
			headers: {
				"Content-Type": "application/xml",
			},
		}
	);
}
