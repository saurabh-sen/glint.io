import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Task } from "@glint/shared";
import { EditorContent, Extension, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Placeholder } from "@tiptap/extensions";
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES } from "@glint/shared";
import { EVENTS, on, openPrivacyPane, selection, send, storeRead, storeWrite, ui, win, type CapturedSelection } from "../bridge/tauri";
import { InputError, validateSubmit, type SubmitInput } from "../core/orchestrator";
import { feedback } from "../app/services";
import { formatBytes } from "../core/modelManager";
import { docToMarkdown, type PMNode } from "../core/markdown";
import { CHAT_IDLE_MS, addTurn, applyTask, forStorage, isActive, newChat, priorTurns, restoreChats, type Chat, type Turn } from "../core/chat";
import { timeAgo, tookText } from "../core/taskText";
import { Answer, Prompt } from "../app/Answer";
import { useDictation } from "../app/useDictation";
import { MicButton } from "../app/MicButton";
import { joinDictation, speechErrorPane } from "../core/speech";

/** Space around the card inside the window, above + below (its shadow must fade out before the window edge). */
const WRAP_PAD_Y = 20 + 44;

/** An unsent prompt survives closing the pill (as editor JSON, so formatting comes back too). */
const DRAFT_KEY = "glint.pill.draft";

const readDraft = (): PMNode | null => {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    return raw ? (JSON.parse(raw) as PMNode) : null;
  } catch {
    return null;
  }
};
const writeDraft = (doc: PMNode | null) => {
  try {
    if (doc) localStorage.setItem(DRAFT_KEY, JSON.stringify(doc));
    else localStorage.removeItem(DRAFT_KEY);
  } catch {
    /* storage unavailable: drafts are a convenience */
  }
};

/** Blocks where Enter means "new line / new item", not "run". */
const MULTILINE_BLOCKS = ["bulletList", "orderedList", "codeBlock", "blockquote"];

/**
 * Pill keys, Notion-style: Enter runs (except inside lists, quotes and code, where it continues the block),
 * Shift+Enter starts a new block, ⌘Enter always runs, Esc closes.
 */
const PillKeys = (handlers: { submit: () => void; close: () => void; newChat: () => void }) =>
  Extension.create({
    name: "pillKeys",
    addKeyboardShortcuts() {
      return {
        Enter: ({ editor }) => {
          if (MULTILINE_BLOCKS.some((b) => editor.isActive(b))) return false;
          handlers.submit();
          return true;
        },
        "Mod-Enter": () => (handlers.submit(), true),
        "Mod-n": () => (handlers.newChat(), true),
        "Shift-Enter": ({ editor }) => editor.commands.splitBlock(),
        Escape: () => (handlers.close(), true),
      };
    },
  });

export function PillWindow() {
  const [captured, setCaptured] = useState<CapturedSelection | null>(null);
  const [attachments, setAttachments] = useState<{ name: string; bytes: number }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState(0);
  /** All chats (newest activity first when listed); `chatId` is the one on screen, null = a fresh one. */
  const [chats, setChats] = useState<Chat[]>([]);
  const [chatId, setChatId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  /** The native file picker takes focus; don't treat that as "clicked away". */
  const picking = useRef(false);
  const visible = useRef(false);
  /** Set by "Continue in chat" in the notch, just before the pill opens. */
  const requestedChat = useRef<string | null>(null);
  const loaded = useRef(false);
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const handlers = useRef({ submit: () => {}, close: () => {}, newChat: () => {} });

  const chat = chats.find((c) => c.id === chatId) ?? null;

  /** Where the words being dictated sit in the editor; replaced as the recognizer revises them. */
  const spoken = useRef<{ from: number; len: number } | null>(null);
  const putSpoken = (text: string, done: boolean) => {
    const ed = editorRef.current;
    if (!ed) return;
    const at = (spoken.current ??= { from: ed.state.selection.to, len: 0 });
    const insert = text ? joinDictation(ed.state.doc.textBetween(0, at.from, "\n"), text) : "";
    const range = { from: at.from, to: at.from + at.len };
    if (insert) ed.chain().insertContentAt(range, { type: "text", text: insert }).run();
    else if (at.len) ed.chain().deleteRange(range).run();
    at.len = insert.length;
    if (done) {
      spoken.current = null;
      ed.setEditable(true);
      ed.chain().focus().setTextSelection(at.from + insert.length).run();
    }
  };
  const dictation = useDictation({
    onPartial: (t) => {
      editorRef.current?.setEditable(false); // keep the typed text still while words stream in
      putSpoken(t, false);
    },
    onFinal: (t) => putSpoken(t, true),
    onDiscard: () => putSpoken("", true),
  });
  const dictating = useRef(false);
  dictating.current = dictation.active;

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: true }, heading: { levels: [1, 2, 3] }, trailingNode: false }),
      Placeholder.configure({ placeholder: "Ask Glint…  Markdown works: # heading, - list, > quote, ``` code" }),
      PillKeys({ submit: () => handlers.current.submit(), close: () => handlers.current.close(), newChat: () => handlers.current.newChat() }),
    ],
    content: readDraft() ?? "",
    autofocus: "end",
    onUpdate: ({ editor }) => {
      if (!dictating.current) setError(null);
      writeDraft(editor.isEmpty ? null : (editor.getJSON() as PMNode));
    },
  });

  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;

  // Chats are kept on this Mac only (the app's "chats" store).
  useEffect(() => {
    void storeRead<Chat[]>("chats")
      .then((saved) => setChats((now) => [...now, ...restoreChats(saved).filter((c) => !now.some((n) => n.id === c.id))]))
      .catch(() => {})
      .finally(() => (loaded.current = true));
  }, []);
  useEffect(() => {
    if (!loaded.current) return;
    const id = setTimeout(() => void storeWrite("chats", forStorage(chats)).catch(() => {}), 400);
    return () => clearTimeout(id);
  }, [chats]);

  // Progress and answers of chat turns, forwarded by the notch (where tasks run).
  useEffect(() => on<Task>(EVENTS.taskUpdate, (t) => setChats((c) => applyTask(c, t))), []);
  useEffect(() => on<string>(EVENTS.openChat, (id) => (requestedChat.current = id)), []);

  /** Hide the pill, keeping whatever is typed as a draft (onUpdate already saved it) and the chat. */
  const close = () => {
    // Esc while dictating only stops the dictation.
    if (dictating.current) return dictation.cancel();
    if (!visible.current) return;
    visible.current = false;
    setError(null);
    setShowHistory(false);
    void win.hide("pill").catch(() => {});
  };

  const startNewChat = () => {
    setChatId(null);
    setShowHistory(false);
    editor?.commands.focus("end");
  };

  const submit = async (ed: Editor | null) => {
    if (!ed) return;
    // Enter while dictating finishes the dictation; press it again to run.
    if (dictating.current) return dictation.stop();
    const payload: SubmitInput = {
      prompt: docToMarkdown(ed.getJSON() as PMNode),
      selectedText: captured?.text ?? null,
      selectedFrom: captured?.app ?? null,
      frontApp: await ui.frontApp().catch(() => null),
      attachments,
    };
    try {
      validateSubmit(payload);
    } catch (e) {
      setError(e instanceof InputError ? e.message : String(e));
      feedback("error");
      return;
    }
    const base = chat ?? newChat();
    const { chat: next, turn } = addTurn(base, payload.prompt.trim(), payload.selectedFrom ?? null);
    setChats((all) => [next, ...all.filter((c) => c.id !== next.id)]);
    setChatId(next.id);
    setShowHistory(false);
    feedback("submit");
    await send(EVENTS.submit, { ...payload, id: turn.id, chatId: next.id, prior: priorTurns(base) } satisfies SubmitInput);
    // Sent: the draft and context are spent; the pill stays open for the answer and follow-ups.
    writeDraft(null);
    ed.commands.clearContent();
    setAttachments([]);
    setCaptured(null);
  };

  handlers.current = { submit: () => void submit(editor), close, newChat: startNewChat };

  // Each open: warm the model, pick the chat, restore the draft, collect the selection captured at the trigger, focus.
  useEffect(
    () =>
      on(EVENTS.pillOpen, () => {
        visible.current = true;
        void send(EVENTS.warm);
        void selection
          .take()
          .then((sel) => setCaptured(sel))
          .catch(() => {});
        const asked = requestedChat.current;
        requestedChat.current = null;
        if (asked) setChatId(asked);
        else
          setChatId((id) => {
            // Back after a while with nothing running: start fresh (the old chat stays in History).
            const c = chatsRef.current.find((x) => x.id === id);
            return c && (c.turns.some(isActive) || Date.now() - c.updatedAt < CHAT_IDLE_MS) ? id : null;
          });
        setShowHistory(false);
        setError(null);
        setOpenKey((k) => k + 1);
        // The window may become key a moment after this event; focus now and again shortly after.
        for (const ms of [0, 60, 180]) setTimeout(() => editor?.commands.focus("end"), ms);
      }),
    [editor],
  );

  // Radial → Dictation: the pill opens and starts listening straight away.
  useEffect(
    () =>
      on(EVENTS.dictate, () => {
        setTimeout(() => void dictation.start(), 120);
      }),
    [dictation.start],
  );

  // Close on Esc wherever focus is, and when the user clicks into another app (the window loses focus).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (dictating.current) dictation.cancel();
        else if (showHistory) setShowHistory(false);
        else close();
      } else if (e.key === "Enter" && dictating.current) {
        // The editor is read-only while words stream in and may not have the keyboard: finish here.
        e.preventDefault();
        dictation.stop();
      }
    };
    const onBlur = () => {
      // A permission prompt or the file picker takes focus; neither means "clicked away".
      if (!picking.current && !dictating.current) close();
    };
    // Whenever the pill's window becomes active, put the caret back in the editor.
    const onFocus = () => {
      picking.current = false;
      if (visible.current && editor && !editor.isFocused) editor.commands.focus("end");
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
    };
  }, [editor, showHistory]);

  // The window follows the card's height (top edge fixed), so the empty area never covers other apps.
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    const fit = () => void win.fitPill(el.offsetHeight + WRAP_PAD_Y).catch(() => {});
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [openKey]);

  // Keep the newest message in view.
  const lastTurn = chat?.turns[chat.turns.length - 1];
  useEffect(() => {
    const el = thread.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatId, chat?.turns.length, lastTurn?.status, lastTurn?.step, openKey]);

  const addFiles = (files: FileList | null) => {
    picking.current = false;
    if (!files) return;
    const next = [...attachments];
    for (const f of Array.from(files)) {
      if (next.length >= MAX_ATTACHMENTS) {
        setError(`At most ${MAX_ATTACHMENTS} attachments.`);
        break;
      }
      if (f.size > MAX_ATTACHMENT_BYTES) {
        setError(`${f.name} is ${formatBytes(f.size)}; the limit is 5 MB.`);
        continue;
      }
      // TODO(attachments): pass file contents to the provider (multimodal) once real providers land.
      next.push({ name: f.name, bytes: f.size });
    }
    setAttachments(next);
    editor?.commands.focus("end");
  };

  const history = [...chats].filter((c) => c.turns.length > 0).sort((a, b) => b.updatedAt - a.updatedAt);

  return (
    // Clicking the transparent area around the pill closes it.
    <div className="pill-wrap" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div key={openKey} ref={card} className="pill">
        {/* The conversation sits above the input and grows upward; the newest message is right above where you type. */}
        {showHistory ? (
          <div className="chat-history">
            {history.map((c) => (
              <div
                key={c.id}
                className={`hist-row ${c.id === chatId ? "current" : ""}`}
                onClick={() => {
                  setChatId(c.id);
                  setShowHistory(false);
                  editor?.commands.focus("end");
                }}
              >
                <span className="hist-title">{c.title}</span>
                <span className="muted small">
                  {c.turns.length} · {timeAgo(c.updatedAt, Date.now())}
                </span>
                <button
                  className="x"
                  title="Delete this chat"
                  onClick={(e) => {
                    e.stopPropagation();
                    setChats((all) => all.filter((x) => x.id !== c.id));
                    if (c.id === chatId) setChatId(null);
                  }}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        ) : (
          chat &&
          chat.turns.length > 0 && (
            <div className="thread" ref={thread}>
              {chat.turns.map((t) => (
                <TurnView key={t.id} turn={t} />
              ))}
            </div>
          )
        )}
        <div className="pill-row">
          <div className="pill-logo" data-tauri-drag-region title="Drag to move" />
          <EditorContent editor={editor} className="pill-editor" />
          <MicButton state={dictation.state} level={dictation.level} onClick={dictation.toggle} />
          <button
            className="icon-btn"
            title="Attach (max 2, 5 MB each)"
            onClick={() => {
              picking.current = true;
              fileInput.current?.click();
            }}
            disabled={attachments.length >= MAX_ATTACHMENTS}
          >
            +
          </button>
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => (addFiles(e.target.files), (e.target.value = ""))} />
        </div>
        {(captured || attachments.length > 0) && (
          <div className="chips">
            {captured && (
              <span className="chip context" title={captured.text}>
                <span className="chip-kind">Selected{captured.app ? ` in ${captured.app}` : ""}</span>“{captured.text.slice(0, 48)}
                {captured.text.length > 48 ? "…" : ""}”
                <button className="x" onClick={() => setCaptured(null)} aria-label="Remove selected text">
                  ×
                </button>
              </span>
            )}
            {attachments.map((a, i) => (
              <span className="chip" key={`${a.name}${i}`}>
                {a.name} <span className="muted">{formatBytes(a.bytes)}</span>
                <button className="x" onClick={() => setAttachments(attachments.filter((_, j) => j !== i))} aria-label={`Remove ${a.name}`}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="pill-foot" data-tauri-drag-region>
          {dictation.error ? (
            <div className="pill-error">
              {dictation.error.message}{" "}
              {speechErrorPane(dictation.error.code) && (
                <button className="link" onClick={() => void openPrivacyPane(speechErrorPane(dictation.error!.code)!).catch(() => {})}>
                  Open Settings
                </button>
              )}
            </div>
          ) : dictation.active ? (
            <div className="pill-hint listening" data-tauri-drag-region>
              <span className="rec-dot" />
              <span>{dictation.state === "starting" ? (dictation.notice ?? "Starting the mic…") : dictation.state === "stopping" ? "Finishing…" : "Listening · pause to finish"}</span>
              <span>
                <kbd>⏎</kbd> done
              </span>
              <span>
                <kbd>Esc</kbd> cancel
              </span>
            </div>
          ) : error ? (
            <div className="pill-error">{error}</div>
          ) : (
            <div className="pill-hint" data-tauri-drag-region>
              <span>
                <kbd>⏎</kbd> {chat ? "reply" : "run"}
              </span>
              <span>
                <kbd>⇧⏎</kbd> new line
              </span>
              <span>
                <kbd>Esc</kbd> close · kept
              </span>
            </div>
          )}
          <div className="pill-actions">
            {chat && (
              <button className="link" onClick={startNewChat} title="Start a new chat (⌘N)">
                New chat
              </button>
            )}
            {history.length > 0 && (
              <button className={`link ${showHistory ? "on" : ""}`} onClick={() => setShowHistory(!showHistory)}>
                History
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function TurnView({ turn }: { turn: Turn }) {
  return (
    <div className="turn">
      <div className="msg user">
        {turn.selectedFrom && <div className="msg-ctx">with text selected in {turn.selectedFrom}</div>}
        <Prompt markdown={turn.prompt} />
      </div>
      <div className={`msg glint ${turn.status}`}>
        {turn.status === "needs_input" ? (
          <div className="msg-wait">
            <span className="dot yellow" />
            <span className="msg-wait-text">{turn.headline}</span>
            <span className="btns">
              <button className="btn primary small" onClick={() => void send(EVENTS.respond, { id: turn.id, approved: true })}>
                Allow
              </button>
              <button className="btn small" onClick={() => void send(EVENTS.respond, { id: turn.id, approved: false })}>
                Skip
              </button>
            </span>
          </div>
        ) : isActive(turn) ? (
          <div className="msg-wait">
            <span className="spinner" />
            <span className="msg-wait-text muted">{turn.step ?? "Thinking"}</span>
            <button className="link" onClick={() => void send(EVENTS.cancel, { id: turn.id })}>
              Stop
            </button>
          </div>
        ) : (
          <>
            <Answer headline={turn.headline} result={turn.result} />
            {tookText(turn.createdAt, turn.finishedAt) && <div className="msg-took">{tookText(turn.createdAt, turn.finishedAt)}</div>}
          </>
        )}
      </div>
    </div>
  );
}
