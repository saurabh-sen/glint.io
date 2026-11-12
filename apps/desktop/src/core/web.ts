/**
 * The agent's web tools on top of Rust's guarded GET (`web_get`):
 * - search: DuckDuckGo's HTML results page (free, no key), parsed into title / URL / snippet
 * - fetch: any public page, reduced to readable text (scripts, menus and footers dropped)
 * Parsing uses the browser's DOMParser, so it is passed in (tests use jsdom).
 */

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export const SEARCH_URL = "https://html.duckduckgo.com/html/?q=";
/** Kept short: every token of results is read by the model before it can answer (~6 ms each on an 8B model). */
export const MAX_RESULTS = 4;
export const MAX_SNIPPET_CHARS = 220;
export const MAX_PAGE_CHARS = 10_000;

type Parse = (html: string) => Document;
export const browserParse: Parse = (html) => new DOMParser().parseFromString(html, "text/html");

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/** DuckDuckGo wraps result links as //duckduckgo.com/l/?uddg=<real url>; unwrap them, skip ads. */
function realUrl(href: string): string | null {
  try {
    const u = new URL(href, "https://duckduckgo.com");
    const target = u.searchParams.get("uddg");
    const url = target ?? u.toString();
    if (/duckduckgo\.com\/y\.js|ad_domain=|ad_provider=/.test(url)) return null;
    return /^https?:\/\//.test(url) ? url : null;
  } catch {
    return null;
  }
}

export function parseSearch(html: string, parse: Parse = browserParse): SearchResult[] {
  const doc = parse(html);
  const out: SearchResult[] = [];
  for (const r of Array.from(doc.querySelectorAll(".result"))) {
    if (r.classList.contains("result--ad")) continue;
    const a = r.querySelector<HTMLAnchorElement>("a.result__a");
    const url = a ? realUrl(a.getAttribute("href") ?? "") : null;
    if (!a || !url) continue;
    const snippet = clean(r.querySelector(".result__snippet")?.textContent);
    out.push({ title: clean(a.textContent), url, snippet: snippet.length > MAX_SNIPPET_CHARS ? `${snippet.slice(0, MAX_SNIPPET_CHARS)}…` : snippet });
    if (out.length >= MAX_RESULTS) break;
  }
  return out;
}

export function formatResults(query: string, results: SearchResult[]): string {
  if (!results.length) return `No web results for "${query}".`;
  return results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`).join("\n");
}

/** Readable text of a page: title + main content, without scripts, styles, navigation or footers. */
export function readableText(html: string, contentType: string, parse: Parse = browserParse): string {
  if (contentType.includes("json") || (!contentType.includes("html") && !/<html|<body|<div/i.test(html))) {
    return html.slice(0, MAX_PAGE_CHARS);
  }
  const doc = parse(html);
  doc.querySelectorAll("script, style, noscript, svg, iframe, nav, footer, header, form, aside, [aria-hidden='true']").forEach((n) => n.remove());
  const root = doc.querySelector("main, article, [role='main']") ?? doc.body;
  const blocks: string[] = [];
  root?.querySelectorAll("h1, h2, h3, h4, p, li, td, th, pre, blockquote").forEach((n) => {
    // Skip containers whose text a child block already contributes.
    if (n.querySelector("p, li, td, h1, h2, h3, h4")) return;
    const t = clean(n.textContent);
    if (t.length > 1) blocks.push(/^H\d$/.test(n.tagName) ? `## ${t}` : t);
  });
  let text = blocks.length ? blocks.join("\n") : clean(root?.textContent);
  const title = clean(doc.title);
  if (title) text = `# ${title}\n${text}`;
  return text.length > MAX_PAGE_CHARS ? `${text.slice(0, MAX_PAGE_CHARS)}\n… page cut at ${MAX_PAGE_CHARS} characters` : text;
}
