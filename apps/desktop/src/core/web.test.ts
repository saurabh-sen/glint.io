// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatResults, parseSearch, readableText } from "./web";

const ddg = readFileSync(join(__dirname, "__fixtures__", "ddg.html"), "utf8");

describe("web search parsing (a real DuckDuckGo page)", () => {
  it("extracts titles, real URLs and snippets", () => {
    const r = parseSearch(ddg);
    expect(r.length).toBeGreaterThanOrEqual(3);
    expect(r[0].url).toMatch(/^https:\/\/(www\.)?goodreturns\.in/);
    expect(r[0].title).toMatch(/Gold Rate Today/);
    expect(r.every((x) => /^https?:\/\//.test(x.url) && !x.url.includes("duckduckgo.com"))).toBe(true);
    expect(r.some((x) => x.snippet.length > 20)).toBe(true);
  });
  it("formats results for the model", () => {
    expect(formatResults("x", [])).toBe('No web results for "x".');
    expect(formatResults("x", [{ title: "T", url: "https://a.b", snippet: "S" }])).toBe("1. T\n   https://a.b\n   S");
  });
});

describe("readable page text", () => {
  it("keeps the content, drops scripts and chrome", () => {
    const html = `<html><head><title>Gold Rate Today</title><script>var x=1</script></head><body>
      <nav><a>Home</a><a>Silver</a></nav>
      <main><h1>Gold price in India</h1><p>24K gold is ₹ 12,340 per gram today.</p>
      <table><tr><th>Carat</th><th>Price</th></tr><tr><td>22K</td><td>₹ 11,310</td></tr></table></main>
      <footer>© 2026</footer></body></html>`;
    const t = readableText(html, "text/html");
    expect(t).toContain("# Gold Rate Today");
    expect(t).toContain("## Gold price in India");
    expect(t).toContain("24K gold is ₹ 12,340 per gram today.");
    expect(t).toContain("₹ 11,310");
    expect(t).not.toMatch(/var x|Silver|© 2026/);
  });
  it("passes JSON through", () => {
    expect(readableText('{"rates":{"INR":93.69}}', "application/json")).toBe('{"rates":{"INR":93.69}}');
  });
});
