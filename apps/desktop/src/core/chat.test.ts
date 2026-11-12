import type { Task } from "@glint/shared";
import { describe, expect, it } from "vitest";
import { addTurn, applyTask, chatTitle, forStorage, newChat, priorTurns, restoreChats } from "./chat";

const task = (over: Partial<Task>): Task => ({
  id: "t", prompt: "p", selectedText: null, attachments: [], status: "running", runtime: "local", headline: "", story: null,
  result: null, toolCalls: [], createdAt: 0, finishedAt: null, ...over,
});

describe("chat", () => {
  it("titles a chat from its first request", () => {
    expect(chatTitle("# How big is\n~/Downloads?")).toBe("How big is");
    const { chat } = addTurn(newChat(1), "who is pm of india", null, 2);
    expect(chat.title).toBe("who is pm of india");
    expect(addTurn(chat, "and of uk?", null, 3).chat.title).toBe("who is pm of india");
  });

  it("follows the task of a turn and builds context from finished turns", () => {
    let { chat, turn } = addTurn(newChat(1), "who is pm of india", null, 2);
    let chats = applyTask([chat], task({ id: turn.id, chatId: chat.id, status: "running" }));
    expect(chats[0].turns[0].step).toBe("Thinking");
    expect(priorTurns(chats[0])).toEqual([]);
    chats = applyTask(chats, task({ id: turn.id, chatId: chat.id, status: "done", headline: "Narendra Modi", result: "Since 2014.", finishedAt: 9 }));
    expect(chats[0].turns[0]).toMatchObject({ status: "done", step: undefined, finishedAt: 9 });
    expect(priorTurns(chats[0])).toEqual([{ prompt: "who is pm of india", answer: "Narendra Modi\nSince 2014." }]);
    // other chats' or unknown tasks change nothing
    expect(applyTask(chats, task({ id: "zzz", chatId: chat.id }))).toBe(chats);
    expect(applyTask(chats, task({ id: turn.id }))).toBe(chats);
  });

  it("marks interrupted turns on restore and stores only chats with turns", () => {
    const { chat } = addTurn(newChat(1), "x", null, 2);
    expect(restoreChats([chat])[0].turns[0]).toMatchObject({ status: "failed", headline: "Interrupted" });
    expect(forStorage([newChat(5), chat])).toHaveLength(1);
    expect(forStorage([chat])[0].turns[0]).not.toHaveProperty("step");
  });
});
