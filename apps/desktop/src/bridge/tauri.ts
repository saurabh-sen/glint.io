import { invoke } from "@tauri-apps/api/core";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { ToolName } from "@glint/shared";
import type { ToolExecutor, ToolResult } from "../core/types";
import { paneLabel, type PrivacyPane } from "../core/permissions";
import { SEARCH_URL, formatResults, parseSearch, readableText } from "../core/web";

interface WebPage {
  url: string;
  status: number;
  contentType: string;
  body: string;
  truncated: boolean;
}
const WEB_OFF = { ok: false, result: "Web access is off (Settings → Web access). Answer from what you know, or say you can't look it up." };
/** Read live from settings so the switch applies to the next step. */
async function webAllowed(): Promise<boolean> {
  const s = await storeRead<{ webAccess?: boolean }>("settings").catch(() => null);
  return s?.webAccess !== false;
}
import type { SecretStore } from "../core/secretStore";
import type { FetchLike } from "../core/apiClient";

export const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** The four fixed windows, plus one `note-<id>` window per sticky note. */
export type WindowLabel = "main" | "radial" | "pill" | "notch" | "cursor";
export type NoteLabel = `note-${string}`;
export type AnyLabel = WindowLabel | NoteLabel;

export const isNoteLabel = (label: string): label is NoteLabel => /^note-[a-z0-9]{1,32}$/i.test(label);
export const noteIdFromLabel = (label: string): string | null => (isNoteLabel(label) ? label.slice(5) : null);

export function currentLabel(): AnyLabel {
  if (isTauri()) return getCurrentWindow().label as AnyLabel;
  // Browser preview (vite dev without Tauri): pick a window with #radial / #pill / #notch / #note-demo.
  const h = location.hash.replace("#", "");
  if (isNoteLabel(h)) return h;
  return (["radial", "pill", "notch", "cursor"].includes(h) ? h : "main") as WindowLabel;
}

async function safeInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) throw new Error(`${cmd} needs the desktop app`);
  return invoke<T>(cmd, args);
}

/* ---------- windows ---------- */
export const win = {
  showPill: () => safeInvoke<void>("show_pill"),
  showRadial: () => safeInvoke<void>("show_radial"),
  /** Size the pill window to its content (points); the top edge stays put. */
  fitPill: (height: number) => safeInvoke<void>("pill_fit", { height }),
  hide: (label: WindowLabel) => safeInvoke<void>("hide_window", { label }),
  openMain: (route?: string) => safeInvoke<void>("open_main", { route: route ?? null }),
};

/** Open a macOS Privacy & Security pane so the user can grant Glint a permission. */
export const openPrivacyPane = (pane: PrivacyPane | "microphone" | "speech_recognition") => safeInvoke<void>("open_privacy_pane", { pane });

/* ---------- speech to text (on device; events on EVENTS.speech) ---------- */
export const speech = {
  /** Start listening for this window; resolves with the session id. Rejects with a SpeechError. */
  start: () => safeInvoke<number>("speech_start"),
  /** Done talking: a `final` event follows. */
  stop: () => safeInvoke<void>("speech_stop"),
  /** Discard: a `stopped` event follows. */
  cancel: () => safeInvoke<void>("speech_cancel"),
};

/* ---------- sticky notes ---------- */
export const NOTE_COLORS = ["yellow", "pink", "blue", "green", "purple", "gray"] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];
export interface Note {
  id: string;
  text: string;
  color: NoteColor;
  pinned: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  createdAt: number;
  updatedAt: number;
}
export type NotePatch = Partial<Pick<Note, "text" | "color" | "pinned">>;
export const notes = {
  /** A new note near the cursor, focused. */
  create: () => safeInvoke<Note>("notes_new"),
  /** Bring every note forward (makes one if there are none). */
  showAll: () => safeInvoke<number>("notes_show_all"),
  list: () => safeInvoke<Note[]>("notes_list"),
  get: (id: string) => safeInvoke<Note | null>("note_get", { id }),
  update: (id: string, patch: NotePatch) => safeInvoke<Note>("note_update", { id, patch }),
  remove: (id: string) => safeInvoke<void>("note_delete", { id }),
};

/* ---------- computer use ---------- */
export const ui = {
  /** The app the user was in when they pressed ⌥Space (null if unknown). */
  frontApp: () => (isTauri() ? safeInvoke<string | null>("ui_front_app") : Promise.resolve(null)),
};

/* ---------- selected text on screen (captured at the trigger) ---------- */
export interface CapturedSelection {
  text: string;
  app: string | null;
}
export const selection = {
  /** The selection captured when the trigger was pressed; returned once, then cleared. */
  take: () => safeInvoke<CapturedSelection | null>("take_selection"),
};

/* ---------- native Liquid Glass shapes (macOS 26+) ---------- */
export interface GlassShape {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
}
export const glass = {
  available: () => safeInvoke<boolean>("glass_available"),
  /** Set the glass shapes behind a window's content; they animate with `curve` over `duration` seconds. */
  setShapes: (label: WindowLabel, update: { shapes: GlassShape[]; duration: number; curve: number[]; spacing: number }) =>
    safeInvoke<void>("glass_set_shapes", { label, update }),
};

/* ---------- notch ---------- */
export interface NotchGeometry {
  hasNotch: boolean;
  notchWidth: number;
  notchHeight: number;
  canvasWidth: number;
  canvasHeight: number;
  /** Native Liquid Glass is available (macOS 26+). */
  glass: boolean;
}
export interface IslandShape {
  w: number;
  h: number;
  r: number;
  visible: boolean;
  /** seconds; 0 jumps */
  duration: number;
}
export const notch = {
  /** Places the window over the notch and returns the notch size (points). */
  geometry: () => safeInvoke<NotchGeometry>("notch_geometry"),
  /** The window area that takes the mouse right now, in window points; null = fully click-through. */
  setHit: (rect: { x: number; y: number; w: number; h: number } | null) => safeInvoke<void>("notch_set_hit", { rect }),
  /** Move the native glass behind the island to its new shape, animated like the CSS. */
  setShape: (shape: IslandShape) => safeInvoke<void>("notch_set_shape", { shape }),
};

/* ---------- events between windows ---------- */
export const EVENTS = {
  submit: "glint://submit",
  settingsChanged: "glint://settings-changed",
  route: "glint://route",
  trayOpen: "glint://open",
  radialOpen: "glint://radial-open",
  pillOpen: "glint://pill-open",
  pointAt: "glint://point-at",
  notchShow: "glint://notch-show",
  notchHover: "glint://notch-hover",
  /** The pill opened: get the model ready (handled where the provider lives, the notch window). */
  warm: "glint://warm",
  /** Notch → pill: a chat turn's task changed (payload: Task). */
  taskUpdate: "glint://task-update",
  /** Pill → notch: answer a confirmation ({ id, approved }) or stop a task ({ id }). */
  respond: "glint://respond",
  cancel: "glint://cancel",
  /** Notch → pill: show this chat (payload: chat id) when the pill opens next. */
  openChat: "glint://open-chat",
  /** Radial → pill: start dictating into the pill. */
  dictate: "glint://dictate",
  /** Rust → the window that started dictation (payload: SpeechEvent). */
  speech: "glint://speech",
  /** Rust → cursor window: glide the companion cursor before an app action (payload: Cue). */
  cursor: "glint://cursor",
} as const;

export function on<T>(event: string, fn: (payload: T) => void): () => void {
  if (!isTauri()) return () => {};
  let un: UnlistenFn | null = null;
  let dead = false;
  void listen<T>(event, (e) => fn(e.payload)).then((u) => (dead ? u() : (un = u)));
  return () => {
    dead = true;
    un?.();
  };
}

export const send = (event: string, payload?: unknown) => (isTauri() ? emit(event, payload) : Promise.resolve());

/* ---------- system ---------- */
export interface SystemInfo {
  deviceHash: string;
  ramGb: number;
  chip: string;
  appleSilicon: boolean;
  osVersion: string;
  appVersion: string;
}

let sysCache: Promise<SystemInfo> | null = null;
export function systemInfo(): Promise<SystemInfo> {
  if (!isTauri())
    return Promise.resolve({ deviceHash: "0".repeat(64), ramGb: 16, chip: "Browser preview", appleSilicon: true, osVersion: "", appVersion: "0.1.0" });
  sysCache ??= safeInvoke<SystemInfo>("system_info").catch((e) => {
    sysCache = null;
    throw e;
  });
  return sysCache;
}

/* ---------- storage ---------- */
export type DocName = "settings" | "tasks" | "licence" | "chats" | "recipes";
const mem = new Map<string, unknown>();
export async function storeRead<T>(name: DocName): Promise<T | null> {
  if (!isTauri()) return (mem.get(name) as T) ?? null;
  return (await safeInvoke<T | null>("store_read", { name })) ?? null;
}
export async function storeWrite(name: DocName, value: unknown): Promise<void> {
  if (!isTauri()) return void mem.set(name, value);
  await safeInvoke<void>("store_write", { name, value });
}

/** Placeholder secret store (0600 file via Rust). TODO(keychain). Never log values. */
export class TauriSecretStore implements SecretStore {
  get(account: string) {
    return safeInvoke<string | null>("secret_get", { account });
  }
  set(account: string, value: string) {
    return safeInvoke<void>("secret_set", { account, value });
  }
  delete(account: string) {
    return safeInvoke<void>("secret_set", { account, value: null });
  }
}

export interface FoldersView {
  folders: string[];
  resolved: string[];
}
export const folders = {
  get: () => safeInvoke<FoldersView>("get_allowlist"),
  set: (list: string[]) => safeInvoke<FoldersView>("set_allowlist", { folders: list }),
};

/* ---------- network ---------- */
/** Tauri's HTTP plugin (no CORS issues from tauri://localhost); plain fetch in a browser preview. */
export const apiFetch: FetchLike = (input, init) => (isTauri() ? tauriFetch(input, init) : fetch(input, init));

export const openExternal = (url: string) => (isTauri() ? openUrl(url) : Promise.resolve(void window.open(url, "_blank")));

/* ---------- tools ---------- */
const errText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : JSON.stringify(e));

const optStr = (v: unknown) => (v === undefined || v === null || v === "" ? null : String(v));
const optNum = (v: unknown) => (v === undefined || v === null || v === "" || !Number.isFinite(Number(v)) ? null : Math.max(0, Math.floor(Number(v))));
const optBool = (v: unknown) => (v === undefined || v === null ? null : v === true || v === "true");

export class TauriToolExecutor implements ToolExecutor {
  private seq = 0;

  async run(tool: ToolName, args: Record<string, unknown>, opts: { confirmed: boolean; signal?: AbortSignal }): Promise<ToolResult> {
    const text = (cmd: string, a: Record<string, unknown>) => safeInvoke<string>(cmd, a).then((result) => ({ ok: true, result }));
    try {
      switch (tool) {
        case "find_file": {
          const r = await safeInvoke<unknown[]>("tool_find_file", { query: String(args.query ?? "") });
          return { ok: true, result: JSON.stringify(r) };
        }
        case "list_dir":
          return await text("tool_list_dir", { path: String(args.path ?? "") });
        case "glob":
          return await text("tool_glob", { pattern: String(args.pattern ?? ""), path: optStr(args.path) });
        case "grep":
          return await text("tool_grep", {
            pattern: String(args.pattern ?? ""),
            path: optStr(args.path),
            include: optStr(args.include),
            ignoreCase: optBool(args.ignore_case),
          });
        case "read_file":
          return await text("tool_read_file", { path: String(args.path ?? ""), offset: optNum(args.offset), limit: optNum(args.limit) });
        case "write_file":
          return await text("tool_write_file", { path: String(args.path ?? ""), content: String(args.content ?? ""), confirmed: opts.confirmed });
        case "edit_file":
          return await text("tool_edit_file", {
            path: String(args.path ?? ""),
            oldString: String(args.old_string ?? ""),
            newString: String(args.new_string ?? ""),
            replaceAll: optBool(args.replace_all),
            confirmed: opts.confirmed,
          });
        case "bash": {
          // Stop (or the task timeout) aborts the signal; kill the command's process group too.
          const callId = `bash_${Date.now().toString(36)}_${(this.seq++).toString(36)}`;
          const stop = () => void safeInvoke<void>("tool_cancel", { callId }).catch(() => {});
          opts.signal?.addEventListener("abort", stop, { once: true });
          try {
            return await text("tool_bash", {
              command: String(args.command ?? ""),
              cwd: optStr(args.cwd),
              timeoutMs: optNum(args.timeout_ms),
              confirmed: opts.confirmed,
              callId,
            });
          } finally {
            opts.signal?.removeEventListener("abort", stop);
          }
        }
        case "open":
          return await text("tool_open", { target: String(args.target ?? "") });
        case "rename_move":
          return await text("tool_rename_move", { from: String(args.from ?? ""), to: String(args.to ?? ""), confirmed: opts.confirmed });
        case "web_search": {
          if (!(await webAllowed())) return WEB_OFF;
          const query = String(args.query ?? "").trim();
          if (!query) return { ok: false, result: "empty search" };
          const page = await safeInvoke<WebPage>("web_get", { url: SEARCH_URL + encodeURIComponent(query) });
          return { ok: true, result: formatResults(query, parseSearch(page.body)) };
        }
        case "web_fetch": {
          if (!(await webAllowed())) return WEB_OFF;
          const page = await safeInvoke<WebPage>("web_get", { url: String(args.url ?? "") });
          if (page.status >= 400) return { ok: false, result: `The site answered ${page.status} for ${page.url}` };
          return { ok: true, result: `${page.url}\n\n${readableText(page.body, page.contentType)}` };
        }
        case "ask_permission":
          // Only reached after the user answered in the notch ("I've allowed it"); opening Settings is the UI's job.
          return {
            ok: true,
            result: `The user says they have allowed ${paneLabel(args.pane)} for Glint. Retry the step that failed.`,
          };
        case "point_at":
          return await text("tool_point_at", { x: Number(args.x ?? 0), y: Number(args.y ?? 0), label: String(args.label ?? "") });
        case "ui_tree":
          return await text("ui_tree", { app: optStr(args.app) });
        case "ui_click":
          return await text("ui_click", { id: optNum(args.id) ?? 0, confirmed: opts.confirmed });
        case "ui_type":
          return await text("ui_type", { text: String(args.text ?? ""), id: optNum(args.id), replace: optBool(args.replace), confirmed: opts.confirmed });
        case "key_press":
          return await text("ui_key", { keys: String(args.keys ?? ""), confirmed: opts.confirmed });
      }
    } catch (e) {
      return { ok: false, result: errText(e) };
    }
  }
}
