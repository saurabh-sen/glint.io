import { useMemo, type ReactNode } from "react";
import { JSONUIProvider, Renderer, defineRegistry } from "@json-render/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { marked, type Token } from "marked";
import { answerSpec, catalog, markdownSpec } from "../core/genui";

/** Links open in the user's browser, and only web links: answers can quote untrusted pages. */
const openLink = (url: string) => {
  if (/^https?:\/\//i.test(url)) void openUrl(url).catch(() => {});
};

/** Inline Markdown (bold, italic, code, links) as React elements, never as HTML. */
function Inline({ text }: { text: string }) {
  const tokens = useMemo(() => marked.Lexer.lexInline(text), [text]);
  return <>{renderInline(tokens)}</>;
}

function renderInline(tokens: Token[]): ReactNode[] {
  return tokens.map((t, i) => {
    const kids = "tokens" in t && t.tokens ? renderInline(t.tokens) : "text" in t ? t.text : t.raw;
    switch (t.type) {
      case "strong":
        return <strong key={i}>{kids}</strong>;
      case "em":
        return <em key={i}>{kids}</em>;
      case "del":
        return <del key={i}>{kids}</del>;
      case "codespan":
        return <code key={i}>{t.text}</code>;
      case "br":
        return <br key={i} />;
      case "link":
        return (
          <a key={i} href={t.href} title={t.href} onClick={(e) => (e.preventDefault(), openLink(t.href))}>
            {kids}
          </a>
        );
      case "escape":
        return t.text;
      default:
        return <span key={i}>{kids}</span>;
    }
  });
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

const { registry } = defineRegistry(catalog, {
  actions: {},
  components: {
    Stack: ({ props, children }) => <div className={`gu-stack ${props.direction === "row" ? "row" : ""}`}>{children}</div>,
    Card: ({ props, children }) => (
      <div className="gu-card">
        {props.title && <div className="gu-card-title">{props.title}</div>}
        {children}
      </div>
    ),
    Heading: ({ props }) => (
      <div className={`gu-h gu-h${props.level ?? 3}`}>
        <Inline text={props.text} />
      </div>
    ),
    Text: ({ props }) => (
      <p className="gu-text">
        <Inline text={props.text} />
      </p>
    ),
    List: ({ props }) => {
      const items = props.items.map((it, i) => (
        <li key={i}>
          <Inline text={str(it)} />
        </li>
      ));
      return props.ordered ? <ol className="gu-list">{items}</ol> : <ul className="gu-list">{items}</ul>;
    },
    Code: ({ props }) => (
      <pre className="gu-code" data-lang={props.language ?? undefined}>
        <code>{props.code}</code>
      </pre>
    ),
    Quote: ({ props }) => (
      <blockquote className="gu-quote">
        <Inline text={props.text} />
      </blockquote>
    ),
    Table: ({ props }) => (
      <div className="gu-table-wrap">
        <table className="gu-table">
          <thead>
            <tr>
              {props.columns.map((c, i) => (
                <th key={i}>
                  <Inline text={str(c)} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {props.rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j}>
                    <Inline text={str(c)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    ),
    Metric: ({ props }) => (
      <div className="gu-metric">
        <div className="gu-metric-label">{props.label}</div>
        <div className="gu-metric-value">{str(props.value)}</div>
        {props.hint && <div className="gu-metric-hint">{props.hint}</div>}
      </div>
    ),
    Badge: ({ props }) => <span className={`gu-badge ${props.tone ?? "info"}`}>{props.text}</span>,
    Link: ({ props }) => (
      <a className="gu-link" href={props.url} title={props.url} onClick={(e) => (e.preventDefault(), openLink(props.url))}>
        {props.label} ↗
      </a>
    ),
    Divider: () => <hr className="gu-hr" />,
  },
});

function SpecView({ spec }: { spec: ReturnType<typeof answerSpec> }) {
  return (
    <JSONUIProvider registry={registry}>
      <Renderer spec={spec} registry={registry} />
    </JSONUIProvider>
  );
}

/** A finished answer, drawn by json-render (Markdown text plus the model's optional ```ui block). */
export function Answer({ headline, result }: { headline: string; result: string | null }) {
  const spec = useMemo(() => {
    try {
      return answerSpec(headline, result ?? "");
    } catch {
      return null;
    }
  }, [headline, result]);
  if (!spec) return <p className="gu-text">{[headline, result].filter(Boolean).join("\n")}</p>;
  return (
    <div className="answer">
      <SpecView spec={spec} />
    </div>
  );
}

/** The user's own message (Markdown from the pill), drawn the same way. */
export function Prompt({ markdown }: { markdown: string }) {
  const spec = useMemo(() => {
    try {
      return markdownSpec(markdown);
    } catch {
      return null;
    }
  }, [markdown]);
  return <div className="answer">{spec ? <SpecView spec={spec} /> : markdown}</div>;
}
