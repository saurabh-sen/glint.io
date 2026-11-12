/**
 * Editor document (TipTap / ProseMirror JSON) → Markdown for the model. Covers what the pill's editor can make:
 * headings, paragraphs, bullet / numbered / task-free lists, quotes, code blocks, rules, hard breaks, and the
 * bold / italic / strike / code / link marks. Unknown nodes fall back to their text.
 */

export interface PMNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: PMNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

const WRAP: Record<string, [string, string]> = { bold: ["**", "**"], italic: ["_", "_"], strike: ["~~", "~~"], code: ["`", "`"] };

function inline(nodes: PMNode[] = []): string {
  return nodes
    .map((n) => {
      if (n.type === "hardBreak") return "\n";
      if (n.type !== "text") return inline(n.content);
      let t = n.text ?? "";
      const marks = n.marks ?? [];
      // code innermost, link outermost
      const order = ["code", "strike", "italic", "bold"];
      for (const m of [...marks].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type))) {
        const w = WRAP[m.type];
        if (w) t = `${w[0]}${t}${w[1]}`;
      }
      const link = marks.find((m) => m.type === "link");
      if (link?.attrs?.href) t = `[${t}](${String(link.attrs.href)})`;
      return t;
    })
    .join("");
}

const indent = (text: string, pad: string) =>
  text
    .split("\n")
    .map((l, i) => (i === 0 || !l ? l : pad + l))
    .join("\n");

function block(n: PMNode): string {
  switch (n.type) {
    case "paragraph":
      return inline(n.content);
    case "heading":
      return `${"#".repeat(Number(n.attrs?.level ?? 1))} ${inline(n.content)}`;
    case "bulletList":
      return (n.content ?? []).map((li) => `- ${indent(listItem(li), "  ")}`).join("\n");
    case "orderedList": {
      const start = Number(n.attrs?.start ?? 1);
      return (n.content ?? []).map((li, i) => `${start + i}. ${indent(listItem(li), "   ")}`).join("\n");
    }
    case "blockquote":
      return blocks(n.content)
        .split("\n")
        .map((l) => (l ? `> ${l}` : ">"))
        .join("\n");
    case "codeBlock": {
      const lang = n.attrs?.language ? String(n.attrs.language) : "";
      return `\`\`\`${lang}\n${inline(n.content)}\n\`\`\``;
    }
    case "horizontalRule":
      return "---";
    default:
      return n.content ? blocks(n.content) : (n.text ?? "");
  }
}

/** A list item: its first block inline with the marker, nested blocks (sub-lists) on following lines. */
function listItem(li: PMNode): string {
  return (li.content ?? []).map(block).join("\n");
}

function blocks(nodes: PMNode[] = []): string {
  return nodes
    .map(block)
    .filter((b, i, all) => b !== "" || (i > 0 && i < all.length - 1))
    .join("\n\n");
}

export function docToMarkdown(doc: PMNode | null | undefined): string {
  if (!doc) return "";
  return blocks(doc.content).replace(/\n{3,}/g, "\n\n").trim();
}
