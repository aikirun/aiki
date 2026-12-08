import { ImageResponse } from "takumi-js/response";

import { OgCard } from "@/components/og-card";

/**
 * The card for `/`, which is the static marketing page and so cannot pick up meta from a route.
 * `public/index.html` points its `og:image` at the path this route prerenders to.
 */
export function loader() {
	return new ImageResponse(
		<OgCard
			eyebrow="durable execution engine"
			title="Build durable workflows"
			description="An async function that survives crashes, restarts and deploys. Use Aiki inside your app or as its own server."
		/>,
		{
			width: 1200,
			height: 630,
			format: "webp",
		}
	);
}
