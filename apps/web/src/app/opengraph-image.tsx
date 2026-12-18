import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";

/**
 * The link preview (WhatsApp, iMessage, X, LinkedIn, Slack, search results): the notch glowing at the top of a dark
 * screen, the headline, and Glint's cursor at work. Drawn at build time; twitter-image re-uses it.
 */
export const alt = "Glint: tell your Mac what to do. Glint does it, with its own cursor.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const CYAN = "#24c8db";
const YELLOW = "#ffd97a";
const INK = "#0b1012";
const TEXT = "#eef4f5";
const MUTED = "#8fa2a6";

export default async function OpengraphImage() {
  const icon = await readFile(join(process.cwd(), "public/icons/icon-512.png"));
  const iconSrc = `data:image/png;base64,${icon.toString("base64")}`;

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          position: "relative",
          background: `radial-gradient(70% 60% at 82% 8%, rgba(36,200,219,0.30), transparent 70%), radial-gradient(50% 50% at 8% 100%, rgba(255,193,49,0.13), transparent 70%), ${INK}`,
          color: TEXT,
          padding: "0 80px",
        }}
      >
        {/* the notch, glowing amber: Glint is asking before it sends */}
        <div style={{ position: "absolute", top: 0, left: 330, width: 540, display: "flex", justifyContent: "center" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 14,
              width: 460,
              height: 64,
              padding: "0 22px",
              background: "#000",
              borderRadius: "0 0 26px 26px",
              boxShadow: "0 0 0 1.5px rgba(255,170,40,0.9), -8px 4px 22px rgba(255,170,40,0.9), 8px 4px 22px rgba(255,170,40,0.9)",
            }}
          >
            <div style={{ width: 20, height: 20, borderRadius: 10, background: "#ffaa28", display: "flex", alignItems: "center", justifyContent: "center", color: "#1d1200", fontSize: 14, fontWeight: 800 }}>!</div>
            <div style={{ display: "flex", flex: 1, fontSize: 20, color: "#fff" }}>Click “Send” in Mail?</div>
            <div style={{ display: "flex", padding: "6px 14px", borderRadius: 9, background: CYAN, color: "#04161a", fontSize: 17, fontWeight: 700 }}>Confirm</div>
          </div>
        </div>

        {/* brand */}
        <div style={{ display: "flex", alignItems: "center", gap: 18, marginTop: 150 }}>
          <img src={iconSrc} width={64} height={64} alt="" style={{ borderRadius: 15 }} />
          <div style={{ display: "flex", fontSize: 40, fontWeight: 700, letterSpacing: -1 }}>Glint</div>
          <div style={{ display: "flex", marginLeft: 8, padding: "6px 14px", borderRadius: 999, border: "1px solid #1f2a2d", fontSize: 18, color: MUTED }}>
            AI agent for macOS
          </div>
        </div>

        {/* headline */}
        <div style={{ display: "flex", flexDirection: "column", marginTop: 34, fontSize: 76, fontWeight: 700, letterSpacing: -3, lineHeight: 1.04 }}>
          <div style={{ display: "flex" }}>Tell your Mac what to do.</div>
          <div style={{ display: "flex", color: CYAN }}>Glint does it.</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 30, fontSize: 27, color: MUTED }}>
          Press
          <div style={{ display: "flex", padding: "2px 12px", borderRadius: 8, border: "1px solid #2c3a3e", background: "#11181a", color: TEXT, fontSize: 24 }}>Option + Space</div>
          and ask. It opens apps, clicks and types for you.
        </div>

        {/* Glint's cursor, typing */}
        <div style={{ position: "absolute", right: 210, bottom: 110, display: "flex" }}>
          <svg width="54" height="62" viewBox="0 0 26 30">
            <defs>
              <linearGradient id="c" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0.25" stopColor={CYAN} />
                <stop offset="1" stopColor={YELLOW} />
              </linearGradient>
            </defs>
            <path d="M3 2 L3 24 L9 18.5 L13 27.5 L17 25.8 L13.2 17 L21.5 17 Z" fill="url(#c)" stroke="#fff" strokeWidth="1.6" strokeLinejoin="round" />
          </svg>
          <div
            style={{
              display: "flex",
              position: "absolute",
              left: 40,
              top: 50,
              padding: "8px 16px",
              borderRadius: 999,
              background: CYAN,
              color: "#03181b",
              fontSize: 22,
              fontWeight: 700,
              boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
            }}
          >
            Typing…
          </div>
        </div>

        <div style={{ position: "absolute", left: 80, bottom: 44, display: "flex", gap: 26, fontSize: 21, color: MUTED }}>
          <div style={{ display: "flex" }}>Free on a local model</div>
          <div style={{ display: "flex", color: "#2c3a3e" }}>·</div>
          <div style={{ display: "flex" }}>or your own Claude, OpenAI or Kimi key</div>
        </div>
      </div>
    ),
    size,
  );
}
