import { ImageResponse } from "takumi-js/response";

import { OgCard } from "@/components/og-card";

/**
 * The card for `/`, which is the static marketing page and so cannot pick up meta from a route.
 * `public/index.html` points its `og:image` at the path this route prerenders to.
 */
export function loader() {
	return new ImageResponse(
		<OgCard
			title="Durable workflow engine"
			description="An async function that survives crashes, restarts and deploys. Run it inside your app or as its own server."
		/>,
		{
			width: 1200,
			height: 630,
			format: "webp",
		}
	);
}
