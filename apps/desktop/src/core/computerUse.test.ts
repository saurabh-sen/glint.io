import { describe, expect, it } from "vitest";
import type { Task, ToolCall } from "@glint/shared";
import { OLD_SNAPSHOT, TOOL_SPECS, buildMessages, trimSnapshots } from "./ollama";
import { Orchestrator } from "./orchestrator";
import { alwaysAsk, describeConfirmation, elementLabel, needsConfirmation } from "./permissions";
import type { LlmProvider, ProviderStep, ToolExecutor } from "./types";

const TREE = [
  'App: Mail · window "Inbox"',
  "3 elements (screen points, x,y = top-left):",
  '[1] TextField "To:" value="sam@example.com" (100,80 300×22)',
  '[2] TextArea "Message body" (100,140 600×300)',
  '[3] Button "Send" (840,612 80×28)',
  "",
].join("\n");

const call = (tool: ToolCall["tool"], args: Record<string, unknown>, result: string | null, ok: boolean | null = true): ToolCall => ({
  tool,
  args,
  result,
  ok,
  needsConfirmation: false,
});

describe("computer use: confirmations", () => {
  it("asks before clicking, typing or pressing keys, never before looking", () => {
    expect(needsConfirmation("ui_tree", {})).toBe(false);
    expect(needsConfirmation("ui_click", { id: 3 })).toBe(true);
    expect(needsConfirmation("ui_type", { text: "hi" })).toBe(true);
    expect(needsConfirmation("key_press", { keys: "cmd+t" })).toBe(true);
  });

  it("names the element from the latest snapshot, not a bare id", () => {
    const history = [call("ui_tree", {}, TREE)];
    expect(elementLabel(3, history)).toBe('Button "Send" in Mail');
    expect(elementLabel(1, history)).toBe('TextField "To:" in Mail');
    expect(describeConfirmation("ui_click", { id: 3 }, history)).toBe('Confirm: click Button "Send" in Mail');
    expect(describeConfirmation("ui_type", { id: 2, text: "Hi Sam\nSee you" }, history)).toBe(
      'Confirm: type "Hi Sam⏎See you" into TextArea "Message body" in Mail',
    );
    expect(describeConfirmation("key_press", { keys: "cmd+shift+d" })).toBe("Confirm: press cmd+shift+d");
  });

  it("falls back to the id when no snapshot lists it", () => {
    expect(describeConfirmation("ui_click", { id: 9 }, [])).toBe("Confirm: click element 9");
    expect(elementLabel(9, [call("ui_tree", {}, TREE)])).toBe("element 9 in Mail");
  });

  it("uses the newest snapshot when there are several", () => {
    const newer = TREE.replace('Button "Send"', 'Button "Send now"');
    expect(elementLabel(3, [call("ui_tree", {}, TREE), call("ui_click", { id: 1 }, "ok"), call("ui_tree", {}, newer)])).toBe(
      'Button "Send now" in Mail',
    );
  });
});

describe("computer use: model context", () => {
  it("offers the four computer-use tools to the model", () => {
    const names = TOOL_SPECS.map((t) => t.function.name);
    expect(names).toEqual(expect.arrayContaining(["ui_tree", "ui_click", "ui_type", "key_press"]));
  });

  it("keeps only the latest snapshot in full", () => {
    const history = [call("ui_tree", {}, TREE), call("ui_click", { id: 3 }, "Pressed"), call("ui_tree", {}, "App: Mail\nnew")];
    const trimmed = trimSnapshots(history);
    expect(trimmed[0].result).toBe(OLD_SNAPSHOT);
    expect(trimmed[1].result).toBe("Pressed");
    expect(trimmed[2].result).toBe("App: Mail\nnew");
    expect(history[0].result).toBe(TREE); // the task's own record is untouched
  });

  it("leaves failed snapshots alone (the error matters) and sends the trimmed history", () => {
    const history = [call("ui_tree", {}, "permission missing", false), call("ui_tree", {}, TREE)];
    expect(trimSnapshots(history)[0].result).toBe("permission missing");
    const msgs = buildMessages(
      { prompt: "send it", selectedText: null, attachments: [], history: [call("ui_tree", {}, TREE), call("ui_tree", {}, "App: Mail\nlatest")] },
      { home: "/Users/me", folders: [] },
    );
    const toolTexts = msgs.filter((m) => m.role === "tool").map((m) => m.content);
    expect(toolTexts).toEqual([OLD_SNAPSHOT, "App: Mail\nlatest"]);
    expect(msgs[0].content).toContain("call ui_tree");
  });
});

describe("computer use: steps that always ask", () => {
  const history = [
    call(
      "ui_tree",
      {},
      TREE + '[4] Button "Delete Draft" (10,10 80×20)\n[5] Button "Bold" (10,40 30×20)\n[6] Link "Unsubscribe" (10,70 90×20)\n',
    ),
  ];

  it("asks before sends, deletes, unsubscribes and unknown elements, even in automatic mode", () => {
    expect(alwaysAsk("ui_click", { id: 3 }, history)).toBe(true); // Send
    expect(alwaysAsk("ui_click", { id: 4 }, history)).toBe(true); // Delete Draft
    expect(alwaysAsk("ui_click", { id: 6 }, history)).toBe(true); // Unsubscribe
    expect(alwaysAsk("ui_click", { id: 42 }, history)).toBe(true); // not in the snapshot
    expect(alwaysAsk("ui_click", { id: 5 }, history)).toBe(false); // Bold
    expect(alwaysAsk("ui_click", { id: 1 }, history)).toBe(false); // the To: field
  });

  it("asks before Return, ⌘⌫, ⌘Q and ⌘W, and before typed text with a line break", () => {
    for (const keys of ["return", "Enter", "cmd+return", "cmd+delete", "⌘Q", "cmd + w"]) expect(alwaysAsk("key_press", { keys })).toBe(true);
    for (const keys of ["cmd+t", "down", "tab", "escape", "cmd+shift+n"]) expect(alwaysAsk("key_press", { keys })).toBe(false);
    expect(alwaysAsk("ui_type", { text: "hello\n" })).toBe(true);
    expect(alwaysAsk("ui_type", { text: "hello" })).toBe(false);
    expect(alwaysAsk("ask_permission", { pane: "accessibility" })).toBe(true);
    expect(alwaysAsk("bash", { command: "rm x" })).toBe(false); // bash keeps its own rules
  });

  it("automatic mode runs a plain click but stops for Send", async () => {
    const steps: ProviderStep[] = [
      { type: "tool", tool: "ui_tree", args: {} },
      { type: "tool", tool: "ui_click", args: { id: 1 } },
      { type: "tool", tool: "ui_click", args: { id: 3 } },
      { type: "final", headline: "Sent", story: "", result: "" },
    ];
    let i = 0;
    const provider: LlmProvider = { runtime: "local", name: "script", next: async () => steps[i++] };
    const ran: { tool: string; confirmed: boolean }[] = [];
    const tools: ToolExecutor = {
      async run(tool, _args, { confirmed }) {
        ran.push({ tool, confirmed });
        return { ok: true, result: tool === "ui_tree" ? TREE : "ok" };
      },
    };
    const orch = new Orchestrator({ resolveProvider: async () => provider, tools, autoApprove: () => true, newId: () => "t1" });
    const waiting = new Promise<Task>((resolve) => orch.subscribe((t) => t.status === "needs_input" && resolve(t)));
    orch.submit({ prompt: "send the mail" });
    const t = await waiting;
    expect(t.headline).toBe('Confirm: click Button "Send" in Mail');
    expect(ran).toEqual([
      { tool: "ui_tree", confirmed: false },
      { tool: "ui_click", confirmed: true }, // the To: field: automatic
    ]);
    orch.cancel("t1");
  });
});

describe("computer use: the app the user was in", () => {
  it("tells the model which app 'this' and 'the text box' refer to", () => {
    const msgs = buildMessages(
      { prompt: "write something in the text input", frontApp: "TextEdit", selectedText: null, attachments: [], history: [] },
      { home: "/Users/me", folders: [] },
    );
    const user = msgs.find((m) => m.role === "user")!.content;
    expect(user).toContain("<app-in-front>\nTextEdit\n</app-in-front>");
    expect(user.indexOf("<app-in-front>")).toBeLessThan(user.indexOf("<user-request>"));
    expect(msgs[0].content).toContain("instead of asking");
  });
});
