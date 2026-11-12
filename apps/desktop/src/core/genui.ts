import { defineCatalog, nestedToFlat, validateSpec, type Spec } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { marked, type Token, type Tokens } from "marked";
import { z } from "zod";

/**
 * Answers in the chat are drawn by json-render: every answer becomes a spec built from this catalog.
 * - The model's plain Markdown is turned into Heading / Text / List / Code / Quote / Table elements here.
 * - For data (tables, figures, several items) the model may add ONE fenced ```ui block: a nested component tree
 *   `{"type": "...", "props": {...}, "children": [...]}`. It is checked against the catalog; anything invalid
 *   is dropped, so a bad block never breaks the answer.
 * The model gets GENUI_GUIDE (a few lines), not json-render's generated prompt (~4k tokens of JSONL, state and
 * action rules): too much for a small local model on every step, and Glint only needs static display.
 */

const opt = <T extends z.ZodTypeAny>(t: T) => t.nullish();
const cell = z.union([z.string(), z.number()]);

export const COMPONENTS = {
  Stack: { props: z.object({ direction: opt(z.enum(["row", "column"])) }), slots: ["default"], description: "Lays out children in a row or column" },
  Card: { props: z.object({ title: opt(z.string()) }), slots: ["default"], description: "Groups related content" },
  Heading: { props: z.object({ text: z.string(), level: opt(z.number().int().min(1).max(3)) }), description: "Section title" },
  Text: { props: z.object({ text: z.string() }), description: "Paragraph; inline Markdown (bold, italic, code, links)" },
  List: { props: z.object({ items: z.array(cell), ordered: opt(z.boolean()) }), description: "Bulleted or numbered list" },
  Code: { props: z.object({ code: z.string(), language: opt(z.string()) }), description: "Code or command output" },
  Quote: { props: z.object({ text: z.string() }), description: "Quoted text" },
  Table: { props: z.object({ columns: z.array(cell).min(1), rows: z.array(z.array(cell)) }), description: "Table with a header row" },
  Metric: { props: z.object({ label: z.string(), value: cell, hint: opt(z.string()) }), description: "One important number or value" },
  Badge: { props: z.object({ text: z.string(), tone: opt(z.enum(["ok", "warn", "bad", "info"])) }), description: "Short status label" },
  Link: { props: z.object({ label: z.string(), url: z.string() }), description: "Web link" },
  Divider: { props: z.object({}), description: "Horizontal rule" },
};

export type ComponentName = keyof typeof COMPONENTS;

export const catalog = defineCatalog(schema, { components: COMPONENTS, actions: {} });

/** System prompt lines that teach the model the optional ```ui block. Kept short and stable (prompt cache). */
export const GENUI_GUIDE = [
  "Optional visual answer: when the answer is a table, a comparison, a few key numbers or a list of items, add ONE block at the end of your reply:",
  '```ui\n{"type":"Table","props":{"columns":["Folder","Size"],"rows":[["Downloads","2.1G"],["Desktop","340M"]]}}\n```',
  'Components: Table{columns,rows}, Metric{label,value,hint?}, List{items,ordered?}, Badge{text,tone:"ok"|"warn"|"bad"|"info"}, Link{label,url}, Card{title?} and Stack{direction:"row"|"column"} (both take "children":[...]).',
  "Only real values from your tools or knowledge. Skip the block for short or simple answers.",
].join("\n");

/* ---------------- the ```ui block ---------------- */

const UI_BLOCK = /```ui[ \t]*\n([\s\S]*?)(?:\n```|$)/i;

/** Separate the answer text from its ```ui block (the JSON, unparsed). */
export function splitUi(text: string): { text: string; ui: string | null } {
  const m = text.match(UI_BLOCK);
  if (!m) return { text: text.trim(), ui: null };
  return { text: (text.slice(0, m.index) + text.slice(m.index! + m[0].length)).trim(), ui: m[1].trim() };
}

/** The answer without its ```ui block, for places that show plain text (notch rows, peeks). */
export const withoutUi = (text: string) => splitUi(text).text;

interface Node {
  type: ComponentName;
  props: Record<string, unknown>;
  children?: Node[];
}

const MAX_NODES = 60;

/**
 * Check a model-made tree against the catalog. Unknown or malformed nodes are dropped (with their subtree);
 * props written beside "type" instead of inside "props" are accepted, since small models do that.
 */
export function checkTree(raw: unknown, budget = { n: MAX_NODES }): Node | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || budget.n <= 0) return null;
  const { type, props, children, ...rest } = raw as Record<string, unknown>;
  if (typeof type !== "string" || !(type in COMPONENTS)) return null;
  const def = COMPONENTS[type as ComponentName];
  const parsed = def.props.safeParse(props && typeof props === "object" ? props : rest);
  if (!parsed.success) return null;
  budget.n -= 1;
  const node: Node = { type: type as ComponentName, props: parsed.data as Record<string, unknown> };
  if ("slots" in def) {
    node.children = (Array.isArray(children) ? children : []).map((c) => checkTree(c, budget)).filter((c): c is Node => !!c);
    if (node.children.length === 0) return null;
  }
  return node;
}

export function parseUi(json: string): Node | null {
  try {
    const v = JSON.parse(json) as unknown;
    // A bare array of nodes is read as a column.
    return checkTree(Array.isArray(v) ? { type: "Stack", props: {}, children: v } : v);
  } catch {
    return null;
  }
}

/* ---------------- Markdown → nodes ---------------- */

const cellText = (c: Tokens.TableCell) => c.text;

function mdNodes(markdown: string): Node[] {
  const out: Node[] = [];
  const walk = (tokens: Token[]) => {
    for (const t of tokens) {
      switch (t.type) {
        case "space":
          break;
        case "heading":
          out.push({ type: "Heading", props: { text: (t as Tokens.Heading).text, level: Math.min(3, (t as Tokens.Heading).depth) } });
          break;
        case "paragraph":
          out.push({ type: "Text", props: { text: (t as Tokens.Paragraph).text } });
          break;
        case "list": {
          const l = t as Tokens.List;
          out.push({ type: "List", props: { items: l.items.map((i) => i.text.trim()), ordered: l.ordered } });
          break;
        }
        case "code":
          out.push({ type: "Code", props: { code: (t as Tokens.Code).text, language: (t as Tokens.Code).lang || null } });
          break;
        case "blockquote":
          out.push({ type: "Quote", props: { text: (t as Tokens.Blockquote).text.trim() } });
          break;
        case "table": {
          const tb = t as Tokens.Table;
          out.push({ type: "Table", props: { columns: tb.header.map(cellText), rows: tb.rows.map((r) => r.map(cellText)) } });
          break;
        }
        case "hr":
          out.push({ type: "Divider", props: {} });
          break;
        default:
          // html and anything unexpected: shown as text, never as markup.
          if ("raw" in t && String(t.raw).trim()) out.push({ type: "Text", props: { text: String(t.raw).trim() } });
      }
    }
  };
  walk(marked.lexer(markdown));
  return out;
}

/* ---------------- the answer as a spec ---------------- */

/**
 * The full answer as a json-render spec: the headline (unless the text already starts with it), the Markdown
 * text, then the model's ```ui block if it is valid. An invalid block is shown as code so nothing is lost.
 */
export function answerSpec(headline: string, result: string): Spec {
  const { text, ui } = splitUi(result);
  const nodes: Node[] = [];
  const lead = headline.trim();
  // The headline is often the text's first sentence (cut with "…" for the notch): don't say it twice.
  const bare = (x: string) => x.replace(/…$/, "").replace(/[*_`#\s]/g, "");
  if (lead && !bare(text).startsWith(bare(lead))) nodes.push({ type: "Heading", props: { text: lead, level: 3 } });
  nodes.push(...mdNodes(text));
  if (ui) {
    const tree = parseUi(ui);
    nodes.push(tree ?? { type: "Code", props: { code: ui, language: "json" } });
  }
  return toSpec(nodes);
}

/** A user prompt (Markdown from the pill) as a spec. */
export const markdownSpec = (markdown: string): Spec => toSpec(mdNodes(markdown));

function toSpec(nodes: Node[]): Spec {
  const root: Node = { type: "Stack", props: { direction: "column" }, children: nodes };
  const spec = nestedToFlat(root as unknown as Record<string, unknown>);
  const issues = validateSpec(spec);
  if (!issues.valid) throw new Error(`answer spec invalid: ${JSON.stringify(issues.issues)}`);
  return spec;
}
