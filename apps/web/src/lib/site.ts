/**
 * The site's public address, used for absolute links in link previews (WhatsApp, X, Slack and search engines need
 * absolute og:image URLs). Set NEXT_PUBLIC_SITE_URL once there is a custom domain; until then Vercel's production
 * address is used, then localhost for development.
 */
export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000")
).replace(/\/+$/, "");

export const SITE_NAME = "Glint";
export const SITE_TITLE = "Glint: tell your Mac what to do";
export const SITE_DESCRIPTION =
  "An AI agent for your Mac. Press ⌥Space and ask: Glint opens apps, clicks, types and finds files with its own cursor, and asks before anything risky. Runs on a free local model or your own Claude, OpenAI or Kimi key.";
/** Short line for previews that cut text early (WhatsApp, iMessage). */
export const SITE_TAGLINE = "Press ⌥Space and ask. Glint does it on your Mac, with its own cursor.";
