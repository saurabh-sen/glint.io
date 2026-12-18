import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MAX_TOOL_CALLS, statusColour, type ByokProvider, type Task, type ToolName } from "@glint/shared";
import { homeDir } from "@tauri-apps/api/path";
import { EVENTS, apiFetch, folders, isTauri, notch, on, openPrivacyPane, send, storeRead, storeWrite, TauriToolExecutor, win, type NotchGeometry } from "../bridge/tauri";
import { Answer } from "../app/Answer";
import { motion } from "@glint/design";
import { PANEL, collapsedSize, openHeight, pendingText, summarize } from "../core/notchState";
import { answerLine, argSummary, elapsed, liveStep, timeAgo, tookText } from "../core/taskText";
import { Orchestrator, type SubmitInput } from "../core/orchestrator";
import { MockByokProvider, NoPlanError, pickProvider } from "../core/providers";
import { CloudDiversionProvider, OllamaProvider, type AgentContext } from "../core/ollama";
import { VENDOR_LABELS, claudeMatcher, cloudProvider } from "../core/cloud";
import { RecipeBook, RecipeProvider, type Recipe } from "../core/recipes";
import type { LlmProvider } from "../core/types";
import { QuickActionProvider } from "../core/quickActions";
import { paneLabel, type PrivacyPane } from "../core/permissions";
import { entitlement } from "../core/licence";
import { byokAccount } from "../core/secretStore";
import { HEARTBEAT_MS, feedback, heartbeat, licenceManager, loadSettings, secrets, type Settings } from "../app/services";

const HISTORY_LIMIT = 50;

/* Island behaviour (ms). Layout sizes live in core/notchState.ts. */
const HOVER_INTENT_MS = 400; // the cursor must rest this long on the notch to open it; leaving earlier cancels (no accidental opens)
const CLOSE_DELAY_MS = 220;
/** After a click inside (pinned), moving away closes more slowly, so reaching for a button doesn't close it. */
const PINNED_CLOSE_DELAY_MS = 1_200;
const PEEK_MS = 4_000;
const HOVER_SLACK = 8;
const DONE_PREVIEW = 3;
const FALLBACK_GEOMETRY: NotchGeometry = { hasNotch: false, notchWidth: 185, notchHeight: 32, canvasWidth: 800, canvasHeight: 400, glass: false };
const SAVED_RESULT_CHARS = 4_000;

const clipText = (s: string | null) => (s && s.length > SAVED_RESULT_CHARS ? `${s.slice(0, SAVED_RESULT_CHARS)}\n…` : s);
/** Tool output can be large; keep tasks.json small. */
const forStorage = (t: Task): Task => ({
  ...t,
  result: clipText(t.result),
  toolCalls: t.toolCalls.map((c) => ({ ...c, result: clipText(c.result) })),
});
const ACTIVE = new Set(["queued", "running", "needs_input"]);

/** The single orchestrator instance for the whole app lives in the (always-alive) notch window. */
function createOrchestrator(): Orchestrator {
  const context = async (): Promise<AgentContext> => ({
    home: await homeDir().catch(() => "~"),
    folders: (await folders.get().catch(() => null))?.resolved ?? [],
  });
  const model = (s: Settings) => new OllamaProvider({ baseUrl: s.ollamaUrl, model: s.ollamaModel, numCtx: s.ollamaNumCtx, think: s.ollamaThink }, apiFetch, context);
  /** A hosted model with the user's own key (Settings → Brain). */
  const hosted = async (s: Settings, brain: ByokProvider | "claude-auto") => {
    const vendor: ByokProvider = brain === "claude-auto" ? "anthropic" : brain;
    const ladder = brain === "claude-auto" ? s.autoLadder : undefined;
    const apiKey = await secrets.get(byokAccount(vendor)).catch(() => null);
    if (!apiKey) throw new Error(`Add your ${VENDOR_LABELS[vendor]} API key in Settings → Brain`);
    const baseUrl = vendor === "openai" ? s.openaiBaseUrl : undefined;
    return cloudProvider({ vendor, apiKey, model: s.cloudModels[vendor] ?? "", effort: s.claudeEffort, baseUrl, ladder }, apiFetch, context);
  };
  // Simple "open X" commands run directly; everything else goes to the model.
  // Saved steps: replay a request Glint has done before, without a model (Settings → Saved steps).
  const book = new RecipeBook({ load: () => storeRead<Recipe[]>("recipes"), save: (r) => storeWrite("recipes", r) });
  /** Quick commands first, then saved steps, then the model. A Claude key lets Haiku match reworded requests. */
  const wrap = async (s: Settings, inner: LlmProvider) => {
    if (!s.actionCache) return new QuickActionProvider(inner);
    const claudeKey = s.brain === "anthropic" || s.brain === "claude-auto" ? await secrets.get(byokAccount("anthropic")).catch(() => null) : null;
    return new QuickActionProvider(new RecipeProvider(inner, book, claudeKey ? claudeMatcher(claudeKey, apiFetch) : null));
  };
  const ollama = (s: Settings) => wrap(s, model(s));
  // The pill opened: load the model and cache the instructions while the user types.
  on(EVENTS.warm, () => {
    void loadSettings()
      .then((s) => ((s.localMode && s.brain === "ollama") || s.plan === "on_device" ? model(s).warm() : undefined))
      .catch(() => {});
  });
  return new Orchestrator({
    tools: new TauriToolExecutor(),
    autoApprove: async () => (await loadSettings()).approvalMode === "auto",
    // The local model handed off: use the hosted model whose key the user saved, if any.
    resolveFallback: async (reason) => {
      const s = await loadSettings();
      const vendor = s.brain === "ollama" ? s.byokProvider : s.brain;
      return hosted(s, vendor).catch(() => new CloudDiversionProvider(reason));
    },
    resolveProvider: async () => {
      const s = await loadSettings();
      // Core mode while auth and the database are postponed: no account, plan or licence needed.
      if (s.localMode) return s.brain === "ollama" ? ollama(s) : wrap(s, await hosted(s, s.brain));
      if (s.plan === "none") throw new NoPlanError();
      if (s.plan === "on_device") {
        if (!s.modelReady) throw new Error("Finish the model download first (Settings).");
        const state = await (await licenceManager()).ensure();
        const ent = entitlement(s.plan, state.kind === "valid" ? state.claims : null, Date.now());
        if (!ent.ok) {
          void win.openMain(ent.reason === "no_licence" ? "settings" : "paywall").catch(() => {});
          throw new Error(ent.reason === "no_licence" ? (state.kind === "none" && state.offline ? "Offline and no saved licence" : "No valid licence") : "Your On-device trial has ended");
        }
      }
      const byok = new MockByokProvider(s.byokProvider, () => secrets.get(byokAccount(s.byokProvider)), { latencyMs: 450 });
      return pickProvider(s.plan, { local: await ollama(s), byok });
    },
  });
}

type Timer = ReturnType<typeof setTimeout> | null;

/** The task searched or read the web (shown as a small badge: the only things that left the Mac). */
const usedWeb = (t: Task) => t.toolCalls.some((c) => c.tool === "web_search" || c.tool === "web_fetch");

type Peek = { kind: "done" | "failed" | "attention"; text: string };
const PEEK_MOOD = { done: "success", failed: "failure", attention: "attention" } as const;
const PEEK_KIND = { done: "Done", failed: "Failed", attention: "Needs you" } as const;

/** "Confirm: run pnpm install" → "Run pnpm install?"; other headlines pass through. */
const askText = (headline: string) => {
  const m = headline.match(/^Confirm:\s*(.+)$/);
  return m ? `${m[1].charAt(0).toUpperCase()}${m[1].slice(1)}?` : headline;
};

export function NotchWindow() {
  const orch = useMemo(createOrchestrator, []);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const [peek, setPeek] = useState<Peek | null>(null);
  /** Plays the attention nudge (a couple of glow pulses) when a task starts waiting for the user. */
  const [nudge, setNudge] = useState(false);
  const [geo, setGeo] = useState<NotchGeometry>(FALLBACK_GEOMETRY);
  const [contentH, setContentH] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const timers = useRef<{ open: Timer; close: Timer; peek: Timer; persist: Timer }>({ open: null, close: null, peek: null, persist: null });
  const hovered = useRef(false);
  const expandedRef = useRef(false);
  const pinnedRef = useRef(false);
  const lastStatus = useRef(new Map<string, Task["status"]>());
  const contentRef = useRef<HTMLDivElement>(null);
  expandedRef.current = expanded;
  pinnedRef.current = pinned;

  const markSeen = () => setSeen(new Set(orch.list().map((t) => t.id)));

  /** Show a task's news for a moment while the island is closed: it finished, or it needs the user. */
  const showPeek = (p: Peek) => {
    if (expandedRef.current) return;
    setPeek(p);
    if (timers.current.peek) clearTimeout(timers.current.peek);
    timers.current.peek = setTimeout(() => setPeek(null), PEEK_MS);
  };

  // history + subscriptions
  useEffect(() => {
    let alive = true;
    void storeRead<Task[]>("tasks").then((h) => {
      if (!alive || !h) return;
      orch.hydrate(h);
      setTasks(orch.list());
      setSeen(new Set(h.map((t) => t.id)));
    });
    const off = orch.subscribe((t, all) => {
      setTasks(all);
      // Chat turns: the pill shows their progress and answer (tool output stays here; it can be large).
      if (t.chatId) void send(EVENTS.taskUpdate, { ...t, toolCalls: t.toolCalls.map((c) => ({ ...c, result: null })) });
      const prev = lastStatus.current.get(t.id);
      lastStatus.current.set(t.id, t.status);
      if (prev && ACTIVE.has(prev) && !ACTIVE.has(t.status)) {
        feedback(t.status === "done" ? "done" : "error");
        showPeek({ kind: t.status === "done" ? "done" : "failed", text: t.headline });
      } else if (t.status === "needs_input" && prev !== "needs_input") {
        // Waiting for the user: say what for, and nudge.
        feedback("open");
        showPeek({ kind: "attention", text: askText(t.headline) });
        setNudge(true);
        setTimeout(() => setNudge(false), 1_300);
      }
      if (timers.current.persist) clearTimeout(timers.current.persist);
      timers.current.persist = setTimeout(() => void storeWrite("tasks", orch.list().slice(0, HISTORY_LIMIT).map(forStorage)).catch(() => {}), 300);
    });
    const offSubmit = on<SubmitInput>(EVENTS.submit, (p) => {
      try {
        orch.submit(p);
      } catch {
        /* pill validates first */
      }
    });
    const offRespond = on<{ id: string; approved: boolean }>(EVENTS.respond, (r) => orch.respond(r.id, r.approved));
    const offCancel = on<{ id: string }>(EVENTS.cancel, (r) => orch.cancel(r.id));
    return () => {
      alive = false;
      off();
      offSubmit();
      offRespond();
      offCancel();
    };
  }, [orch]);

  // licence refresh + heartbeat every 24 h (counts only). Failures are silent here; Settings shows status.
  useEffect(() => {
    const tick = async () => {
      const s = await loadSettings();
      if (!s.account) return;
      if (s.plan === "on_device") await (await licenceManager()).ensure().catch(() => {});
      if (!s.lastHeartbeatAt || Date.now() - s.lastHeartbeatAt > HEARTBEAT_MS) await heartbeat(orch.list()).catch(() => {});
    };
    void tick();
    const id = setInterval(() => void tick(), 3600_000);
    return () => clearInterval(id);
  }, [orch]);

  // Notch size comes from the display (a virtual notch on displays without one).
  useEffect(() => {
    void notch.geometry().then(setGeo).catch(() => {});
  }, []);

  // Material: tinted Liquid Glass where macOS has it, else solid black.
  const [material, setMaterial] = useState<Settings["islandMaterial"]>("glass");
  useEffect(() => {
    const load = () => void loadSettings().then((s) => setMaterial(s.islandMaterial));
    load();
    return on(EVENTS.settingsChanged, load);
  }, []);
  const glass = material === "glass" && geo.glass;

  // A clock for elapsed times, only while something is running.
  const anyActive = tasks.some((t) => ACTIVE.has(t.status));
  useEffect(() => {
    if (!anyActive) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [anyActive]);

  /* ---------- open / close: hover intent, pin on click, close on Esc or clicking elsewhere ---------- */

  const openPanel = () => {
    if (!expandedRef.current) markSeen();
    setPeek(null);
    setNow(Date.now());
    setExpanded(true);
  };
  const closePanel = () => {
    setExpanded(false);
    setPinned(false);
    setSelected(null);
    markSeen(); // results that finished while open were seen
  };
  const clear = (k: "open" | "close") => {
    if (timers.current[k]) clearTimeout(timers.current[k]!);
    timers.current[k] = null;
  };
  const onHover = (inside: boolean) => {
    hovered.current = inside;
    clear("open");
    clear("close");
    if (inside) timers.current.open = setTimeout(openPanel, expandedRef.current ? 0 : HOVER_INTENT_MS);
    // The notch never takes the keyboard (it would steal typing from the pill), so it can't notice clicks
    // elsewhere; a pinned panel just waits longer before closing.
    else timers.current.close = setTimeout(closePanel, pinnedRef.current ? PINNED_CLOSE_DELAY_MS : CLOSE_DELAY_MS);
  };
  const hover = useRef(onHover);
  hover.current = onHover;
  // Rust watches the cursor and reports enter/leave of the hit rect (the window is click-through otherwise).
  useEffect(() => on<boolean>(EVENTS.notchHover, (inside) => hover.current(inside)), []);

  /* ---------- layout ---------- */

  const summary = useMemo(() => summarize(tasks, seen), [tasks, seen]);
  const needsYou = tasks.filter((t) => t.status === "needs_input").length;
  const peeking = !!peek && !expanded;
  const closedSize = collapsedSize(geo, summary, peeking);
  const size = expanded ? { w: PANEL.w, h: openHeight(geo, contentH), r: PANEL.r } : closedSize;

  // The panel content is laid out at its final width while closed too, so its height is known before opening.
  useLayoutEffect(() => {
    const h = contentRef.current?.scrollHeight ?? 0;
    if (h !== contentH) setContentH(h);
  });

  // Tell Rust which area takes the mouse: the open panel, or the closed island with a little slack.
  useEffect(() => {
    const slack = expanded ? 0 : HOVER_SLACK;
    const rect = { x: (geo.canvasWidth - size.w) / 2 - slack, y: 0, w: size.w + slack * 2, h: size.h + slack };
    void notch.setHit(rect).catch(() => {});
  }, [expanded, size.w, size.h, geo.canvasWidth]);

  // The native glass follows the same shape, timing and curve as the CSS (see .island transitions).
  useEffect(() => {
    void notch.setShape({ w: size.w, h: size.h, r: size.r, visible: glass, duration: expanded ? motion.open : motion.close }).catch(() => {});
  }, [glass, expanded, size.w, size.h, size.r]);

  const current = tasks.find((t) => t.status === "running") ?? tasks.find((t) => ACTIVE.has(t.status));
  const sel = selected ? tasks.find((t) => t.id === selected) : undefined;
  const style = {
    "--w": `${size.w}px`,
    "--h": `${size.h}px`,
    "--r": `${size.r}px`,
    "--nh": `${geo.notchHeight}px`,
    "--nw": `${geo.notchWidth}px`,
    "--pw": `${PANEL.w}px`,
    "--ph": `${openHeight(geo, contentH)}px`,
  } as React.CSSProperties;

  return (
    <div className="notch-root">
      <div
        className={`island ${glass ? "material-glass" : "material-solid"} ${expanded ? "open" : "closed"} mood-${peeking ? PEEK_MOOD[peek!.kind] : summary.mood}${pinned ? " pinned" : ""}${nudge && !expanded ? " nudge" : ""}`}
        style={style}
        onMouseDown={() => expanded && setPinned(true)}
        onMouseEnter={isTauri() ? undefined : () => onHover(true)}
        onMouseLeave={isTauri() ? undefined : () => onHover(false)}
      >
        <div className="island-glow" />
        <div className="island-sweep" aria-hidden />
        <div className={`island-body${glass ? " glint-glass-surface" : ""}`}>
          {/* Closed: ears beside the notch while work is pending, or the peek after a task finishes. */}
          <div className="island-compact" aria-hidden={expanded}>
            {peeking ? (
              <>
                <span className="ear left">
                  {peek!.kind === "attention" ? <span className="bang">!</span> : <span className={`dot ${peek!.kind === "done" ? "green" : "red"}`} />}
                </span>
                <span className="ear right peek-kind">{PEEK_KIND[peek!.kind]}</span>
              </>
            ) : summary.mood === "attention" ? (
              <>
                <span className="ear left">
                  <span className="bang">!</span>
                </span>
                <span className="ear right attention-kind">Review</span>
              </>
            ) : summary.mood === "working" ? (
              <>
                <span className="ear left">
                  <span className="ring" />
                </span>
                <span className="ear right">{current && current.status !== "queued" ? elapsed(current.createdAt, now) : summary.pending}</span>
              </>
            ) : null}
          </div>

          {/* The finished task's headline, on a line below the notch where it can be seen. */}
          {peeking && (
            <div className="peek" role="status">
              <span className="peek-text">{peek!.text}</span>
            </div>
          )}

          <div className="island-label" aria-hidden={!summary.showLabel || expanded || peeking}>
            {summary.mood === "working" || summary.mood === "attention" ? (
              pendingText(summary.pending, needsYou)
            ) : (
              <>
                {summary.done > 0 && (
                  <span className="count">
                    <span className="dot green" />
                    {summary.done} done
                  </span>
                )}
                {summary.failed > 0 && (
                  <span className="count">
                    <span className="dot red" />
                    {summary.failed} failed
                  </span>
                )}
              </>
            )}
          </div>

          <div className="island-panel" aria-hidden={!expanded}>
            <div className="panel-content" ref={contentRef}>
              {sel ? (
                <TaskDetail task={sel} orch={orch} onBack={() => setSelected(null)} />
              ) : (
                <TaskSections tasks={tasks} orch={orch} now={now} onOpen={setSelected} />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The open island: Needs you → Running → Done, each row actionable where it matters. */
function TaskSections({ tasks, orch, now, onOpen }: { tasks: Task[]; orch: Orchestrator; now: number; onOpen: (id: string) => void }) {
  const [showAllDone, setShowAllDone] = useState(false);
  const need = tasks.filter((t) => t.status === "needs_input");
  const running = tasks.filter((t) => t.status === "running" || t.status === "queued");
  const done = tasks.filter((t) => !ACTIVE.has(t.status));
  const ok = done.filter((t) => t.status === "done").length;
  const failed = done.length - ok;

  if (tasks.length === 0)
    return (
      <div className="island-empty">
        <b>Nothing running</b>
        <span>Press ⌥Space and ask Glint to do something on your Mac.</span>
        <button className="btn small" onClick={() => void win.showPill().catch(() => {})}>
          New task
        </button>
      </div>
    );

  return (
    <>
      {need.length > 0 && (
        <section>
          <div className="sec">
            <span>Needs you</span>
          </div>
          {need.map((t) => (
            <NeedsYouRow key={t.id} task={t} orch={orch} onOpen={onOpen} />
          ))}
        </section>
      )}
      {running.length > 0 && (
        <section>
          <div className="sec">
            <span>Running</span>
            <span>{running.length}</span>
          </div>
          {running.map((t) => (
            <div className="trow" key={t.id} onClick={() => onOpen(t.id)}>
              {t.status === "queued" ? <span className="dot muted-dot" /> : <span className="ring small" />}
              <div className="t">
                <div className="h">{t.prompt}</div>
                <div className="s mono">{liveStep(t)}</div>
                {t.status === "running" && (
                  <div className="bar">
                    <i />
                  </div>
                )}
              </div>
              <div className="trow-end">
                <span className="meta">{t.status === "queued" ? "queued" : elapsed(t.createdAt, now)}</span>
                <button
                  className="icon-x"
                  title="Stop"
                  onClick={(e) => {
                    e.stopPropagation();
                    orch.cancel(t.id);
                  }}
                >
                  ■
                </button>
              </div>
            </div>
          ))}
        </section>
      )}
      {done.length > 0 && (
        <section>
          <div className="sec">
            <span>Done</span>
            <span className="sec-counts">
              {ok > 0 && (
                <span>
                  <span className="dot green" /> {ok}
                </span>
              )}
              {failed > 0 && (
                <span>
                  <span className="dot red" /> {failed} failed
                </span>
              )}
            </span>
          </div>
          {(showAllDone ? done : done.slice(0, DONE_PREVIEW)).map((t) => (
            <div className="trow" key={t.id} onClick={() => onOpen(t.id)}>
              <span className={`dot ${t.status === "done" ? "green" : "red"}`} />
              <div className="t">
                <div className="h">{t.headline}</div>
                <div className="s">{answerLine(t)}</div>
              </div>
              <span className="meta">
                {usedWeb(t) && (
                  <span className="web-badge" title="Used the web">
                    web
                  </span>
                )}
                <span title={`Finished ${timeAgo(t.finishedAt ?? t.createdAt, now)} ago`}>{tookText(t.createdAt, t.finishedAt) ?? timeAgo(t.createdAt, now)}</span>
              </span>
            </div>
          ))}
        </section>
      )}
      <div className="island-foot">
        {done.length > DONE_PREVIEW ? (
          <button className="link" onClick={() => setShowAllDone(!showAllDone)}>
            {showAllDone ? "Show less" : `Show all ${done.length} finished`}
          </button>
        ) : (
          <span>
            {tasks.length} task{tasks.length === 1 ? "" : "s"}
          </span>
        )}
        <span className="spacer" />
        <button className="link" onClick={() => void win.showPill().catch(() => {})}>
          New task <kbd>⌥Space</kbd>
        </button>
        {done.length > 0 && (
          <button className="link" onClick={() => orch.clearFinished()}>
            Clear finished
          </button>
        )}
      </div>
    </>
  );
}

/** Glint needs a macOS permission: say which and why, open the right Settings pane, continue when allowed. */
function PermissionRow({ task, pane, reason, orch }: { task: Task; pane: unknown; reason: string; orch: Orchestrator }) {
  const [opened, setOpened] = useState(false);
  return (
    <div className="trow need perm">
      <span className="dot yellow" />
      <div className="t">
        <div className="h">
          Glint needs <b>{paneLabel(pane)}</b>
        </div>
        <div className="s">{reason || task.prompt}</div>
      </div>
      <div className="btns" onClick={(e) => e.stopPropagation()}>
        {!opened ? (
          <button
            className="btn primary small"
            onClick={() => {
              setOpened(true);
              void openPrivacyPane(pane as PrivacyPane).catch(() => {});
            }}
          >
            Open Settings
          </button>
        ) : (
          <button className="btn primary small" onClick={() => orch.respond(task.id, true)} title="Glint retries the step">
            I've allowed it
          </button>
        )}
        <button className="btn small" onClick={() => orch.respond(task.id, false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

const ACTION_LABEL: Partial<Record<ToolName, string>> = {
  bash: "Run", edit_file: "Apply", write_file: "Write", rename_move: "Rename", ui_click: "Click", ui_type: "Type", key_press: "Press",
};

/** A task waiting for approval: what it wants to do, and the buttons, right in the row. */
function NeedsYouRow({ task, orch, onOpen }: { task: Task; orch: Orchestrator; onOpen: (id: string) => void }) {
  const call = orch.pendingCall(task.id);
  if (!call) return null;
  if (call.tool === "ask_permission") return <PermissionRow task={task} pane={call.args.pane} reason={String(call.args.reason ?? "")} orch={orch} />;
  const preview =
    call.tool === "bash"
      ? `$ ${String(call.args.command ?? "")}`
      : call.tool === "rename_move"
        ? `${String(call.args.from ?? "")} → ${String(call.args.to ?? "")}`
        : String(call.args.path ?? "");
  return (
    <div className="trow need" onClick={() => onOpen(task.id)}>
      <span className="dot yellow" />
      <div className="t">
        <div className="h">{task.prompt}</div>
        <div className="cmd" title={preview}>
          {call.tool === "edit_file" ? "edit " : call.tool === "write_file" ? "write " : ""}
          {preview}
        </div>
      </div>
      <div className="btns" onClick={(e) => e.stopPropagation()}>
        <button className="btn primary small" onClick={() => orch.respond(task.id, true)}>
          {ACTION_LABEL[call.tool] ?? "Allow"}
        </button>
        <button className="btn small" onClick={() => orch.respond(task.id, true, { forTask: true })} title="Don't ask again until this task ends">
          Allow all
        </button>
        <button className="btn small" onClick={() => orch.respond(task.id, false)} title="Skip this step">
          Skip
        </button>
      </div>
    </div>
  );
}

function TaskDetail({ task, orch, onBack }: { task: Task; orch: Orchestrator; onBack: () => void }) {
  const pending = task.status === "needs_input" ? orch.pendingCall(task.id) : undefined;
  const active = ACTIVE.has(task.status);
  return (
    <>
      <div className="row">
        <button className="btn small" onClick={onBack}>
          ‹ Back
        </button>
        <span className="spacer" />
        {task.chatId && (
          <button
            className="btn small"
            title="Open this conversation in the Glint pill to ask follow-ups"
            onClick={() => void send(EVENTS.openChat, task.chatId).then(() => win.showPill()).catch(() => {})}
          >
            Continue in chat
          </button>
        )}
        {active && (
          <button className="btn small danger" onClick={() => orch.cancel(task.id)}>
            Stop
          </button>
        )}
        <span className={`badge ${task.runtime}`}>{task.runtime === "local" ? "On-device" : "Cloud"}</span>
        <span className={`dot ${statusColour(task.status)}`} />
      </div>
      <div className="detail">
        <h3>{task.headline}</h3>
        {tookText(task.createdAt, task.finishedAt) && <div className="small muted">{tookText(task.createdAt, task.finishedAt)}</div>}
        {pending?.tool === "ask_permission" && <PermissionRow task={task} pane={pending.args.pane} reason={String(pending.args.reason ?? "")} orch={orch} />}
        {pending && pending.tool !== "ask_permission" && (
          <div className="confirm-box">
            <ConfirmPreview tool={pending.tool} args={pending.args} />
            <div className="row">
              <button className="btn primary small" onClick={() => orch.respond(task.id, true)}>
                Confirm
              </button>
              <button className="btn small" onClick={() => orch.respond(task.id, true, { forTask: true })} title="Don't ask again until this task ends">
                Allow for this task
              </button>
              <button className="btn small" onClick={() => orch.respond(task.id, false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        <div className="section">
          <div className="section-title">You asked</div>
          <div>{task.prompt}</div>
          {task.selectedText && <div className="small muted">Context: “{task.selectedText.slice(0, 120)}”</div>}
          {task.attachments.length > 0 && <div className="small muted">Attachments: {task.attachments.map((a) => a.name).join(", ")}</div>}
        </div>
        {task.result && (
          <div className="section">
            <div className="section-title">Result</div>
            <Answer headline="" result={task.result} />
          </div>
        )}
        {task.story && (
          <div className="section">
            <div className="section-title">What I did</div>
            <div>{task.story}</div>
          </div>
        )}
        {task.toolCalls.length > 0 && (
          <div className="section">
            <div className="section-title">
              Steps ({task.toolCalls.length}/{MAX_TOOL_CALLS})
            </div>
            {task.toolCalls.map((c, i) => (
              <details className="tool-call" key={i}>
                <summary>
                  <span className={`dot ${c.ok === null ? "glow" : c.ok ? "green" : "red"}`} />
                  <code>{c.tool}</code>
                  <span className="muted small">{argSummary(c.tool, c.args)}</span>
                </summary>
                {c.result && <pre className="tool-output">{c.result}</pre>}
              </details>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

const shortText = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** What the user is asked to approve: the command, the diff, or the file to be written. */
function ConfirmPreview({ tool, args }: { tool: ToolName; args: Record<string, unknown> }) {
  const note = "Nothing changes unless you confirm.";
  switch (tool) {
    case "bash":
      return (
        <div style={{ marginBottom: 8 }}>
          Glint wants to <b>run</b>
          {args.cwd ? <span className="muted small"> in {String(args.cwd)}</span> : null}
          <pre className="preview">{String(args.command ?? "")}</pre>
          {note}
        </div>
      );
    case "edit_file":
      return (
        <div style={{ marginBottom: 8 }}>
          Glint wants to <b>edit</b> <code>{String(args.path ?? "")}</code>
          {args.replace_all === true && <span className="muted small"> (every occurrence)</span>}
          <pre className="preview diff">
            {String(args.old_string ?? "")
              .split("\n")
              .map((l) => `- ${l}`)
              .join("\n")}
            {"\n"}
            {String(args.new_string ?? "")
              .split("\n")
              .map((l) => `+ ${l}`)
              .join("\n")}
          </pre>
          {note}
        </div>
      );
    case "write_file":
      return (
        <div style={{ marginBottom: 8 }}>
          Glint wants to <b>write</b> <code>{String(args.path ?? "")}</code> (replaces it if it exists)
          <pre className="preview">{shortText(String(args.content ?? ""), 3000)}</pre>
          {note}
        </div>
      );
    case "rename_move":
      return (
        <div style={{ marginBottom: 8 }}>
          Glint wants to <b>rename</b>
          <pre className="preview">
            {String(args.from)}
            {"\n→ "}
            {String(args.to)}
          </pre>
          {note} Existing files are never overwritten.
        </div>
      );
    default:
      return (
        <div style={{ marginBottom: 8 }}>
          Glint wants to use <code>{tool}</code>
          <pre className="preview">{JSON.stringify(args, null, 2)}</pre>
        </div>
      );
  }
}
