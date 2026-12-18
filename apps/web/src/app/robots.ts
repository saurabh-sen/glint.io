import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

export default function robots(): MetadataRoute.Robots {
  return {
    // Admin and the one-time email-link pages aren't for search results.
    rules: [{ userAgent: "*", allow: "/", disallow: ["/admin", "/confirm", "/unsubscribe", "/download"] }],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
