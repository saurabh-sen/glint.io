import { describe, expect, it } from "vitest";
import { docToMarkdown, type PMNode } from "./markdown";

const t = (text: string, ...marks: string[]): PMNode => ({ type: "text", text, marks: marks.map((type) => ({ type })) });
const p = (...content: PMNode[]): PMNode => ({ type: "paragraph", content });
const doc = (...content: PMNode[]): PMNode => ({ type: "doc", content });
const li = (...content: PMNode[]): PMNode => ({ type: "listItem", content });

describe("editor → markdown", () => {
  it("paragraphs and inline marks", () => {
    expect(docToMarkdown(doc(p(t("Make "), t("this", "bold"), t(" "), t("short", "italic"), t(" and run "), t("ls", "code"))))).toBe(
      "Make **this** _short_ and run `ls`",
    );
  });
  it("headings, lists, nested lists, quotes, code, rules", () => {
    const md = docToMarkdown(
      doc(
        { type: "heading", attrs: { level: 2 }, content: [t("Plan")] },
        { type: "bulletList", content: [li(p(t("one")), { type: "bulletList", content: [li(p(t("one.a")))] }), li(p(t("two")))] },
        { type: "orderedList", attrs: { start: 1 }, content: [li(p(t("first"))), li(p(t("second")))] },
        { type: "blockquote", content: [p(t("quoted"))] },
        { type: "codeBlock", attrs: { language: "sh" }, content: [t("du -sh ~/Downloads")] },
        { type: "horizontalRule" },
      ),
    );
    expect(md).toBe(
      "## Plan\n\n- one\n  - one.a\n- two\n\n1. first\n2. second\n\n> quoted\n\n```sh\ndu -sh ~/Downloads\n```\n\n---",
    );
  });
  it("links and hard breaks", () => {
    const link: PMNode = { type: "text", text: "docs", marks: [{ type: "link", attrs: { href: "https://x.dev" } }] };
    expect(docToMarkdown(doc(p(t("see "), link, { type: "hardBreak" }, t("next line"))))).toBe("see [docs](https://x.dev)\nnext line");
  });
  it("empty editor is empty text", () => {
    expect(docToMarkdown(doc(p()))).toBe("");
    expect(docToMarkdown(null)).toBe("");
  });
});
