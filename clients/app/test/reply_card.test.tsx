// @vitest-environment jsdom
import { describe, it, expect, vi, onTestFinished, beforeEach, afterEach } from "vitest";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { loadConversation } from "../src/reply_send";
import NeedsYou from "../src/screens/needs_you";
import type { Nav } from "../src/screens/shell";
import type { AiAction, ReplyThread, Task } from "../src/types";

const DRAFT = "Friday works. I’ll book the room.";
const LINK = "https://studio.slack.com/archives/C1/p1766350000000100";
const said = (id: string, text: string) => ({ id, name: "Priya", mine: false, at: "2026-12-21T22:00:00Z", text });
const thread = (seen: string, ...messages: ReplyThread["messages"]): ReplyThread => ({ to: "C1", channel: "studio", person: "Priya", messages, total: messages.length, link: LINK, seen });
const MAIL: ReplyThread = { ...thread("s1", said("1", "Does Friday work?")), to: "t1", channel: null, address: "priya@studio.example", subject: "Room", link: "https://mail.google.com/mail/#all/t1" };

let seq = 0;

// Needs you with one drafted reply, and a server whose answer to a send
// each test sets.
async function open(answer: (n: number) => Response | Promise<Response>, mail = false, needs: object[] = []) {
  const id = `m${++seq}`;
  const reply = { limit: 5000, direct: false, text: DRAFT, state: "waiting", started_at: null };
  let action: AiAction = {
    id, run_id: "r1", status: "proposed", remote: true, ...(mail ? {
      tool: "u1__gmail_create_draft", summary: "Save a draft in Gmail", server: "Gmail", arguments: { threadId: "t1", body: DRAFT },
      reply: { ...reply, service: "Gmail", draft: true, field: "body" }
    } : {
      tool: "u1__slack_send_message", summary: "Send a message in Slack", server: "Slack", arguments: { channel_id: "C1", thread_ts: "1766350000.000100", message: DRAFT },
      reply: { ...reply, service: "Slack", draft: false, field: "message" }
    })
  } as unknown as AiAction;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const server = fakeServer({ needs });
  server.me.user.ai_enabled = true;
  const ai = fakeAi(server, [action], { saved: true });
  const sends: { text: string; seen: string; again?: string }[] = [];
  const edits: Record<string, unknown>[] = [];
  const service: { thread: ReplyThread; refusal?: { error: string; code: string } | undefined; named?: () => Promise<Response> } = { thread: mail ? MAIL : thread("s1", said("1", "Does Friday work?")) };
  const update = (next: Partial<AiAction>) => (action = { ...action, ...next });
  const unconfirm = (started_at: string) => update({ reply: { ...action.reply!, state: "unconfirmed", started_at } });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: (async (url: string, init: RequestInit = {}) => {
    const path = new URL(String(url)).pathname.replace(/^\/api\/v1/, "");
    if (path === `/ai/actions/${id}/thread` && String(url).endsWith("?names=true")) return service.named?.() ?? json({}, 500);
    if (path === `/ai/actions/${id}/thread`) return service.refusal ? json(service.refusal, 409) : json(service.thread);
    if (path === `/ai/actions/${id}/send`) {
      sends.push(JSON.parse(String(init.body)));
      return answer(sends.length);
    }
    if (path === `/ai/actions/${id}` && init.method === "PATCH") {
      const next = JSON.parse(String(init.body)).arguments;
      edits.push(next);
      return json(update({ arguments: next, reply: { ...action.reply!, text: next[action.reply!.field] } }));
    }
    if (path === "/ai/runs/r1") return json({ id: "r1", conversation_id: "r1", prompt: "", reply: "", status: "done", error: null, question: null, actions: [action] });
    return ai.fetch(url, init);
  }) as typeof fetch });
  await store.refresh();
  await store.ai.loadProposals();
  const el = document.body.appendChild(document.createElement("div"));
  let dispose = () => {};
  const show = () => { dispose = render(() => <NeedsYou store={store} nav={{ go: vi.fn() } as unknown as Nav} />, el); };
  const leave = () => { dispose(); dispose = () => {}; };
  show();
  onTestFinished(() => { leave(); window.dispatchEvent(new Event("pagehide")); el.remove(); store.stop(); });
  // Another card can have come first.
  await vi.waitFor(() => [...el.querySelectorAll<HTMLElement>(".needs-row")].find((r) => r.dataset.needRow!.startsWith("changes:"))!.click());
  await vi.waitFor(() => expect(button(el, mail ? "Save draft" : "Send").disabled).toBe(false));
  return { id, store, el, sends, edits, service, show, leave, json, update, unconfirm, sent: () => json(update({ status: "applied", result: { link: service.thread.link } })) };
}

const button = (node: Element, label: string) => [...node.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label)!;
const labels = (node: Element) => [...node.querySelectorAll("button, a")].map((b) => b.textContent);
const note = () => document.querySelector<HTMLElement>("#note:not([hidden])");
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

// A pane with room for the list and the open card, as CSS decides.
beforeEach(() => {
  const css = document.head.appendChild(document.createElement("style"));
  css.textContent = "[hidden] { display: none !important; } .needs:not([data-compact], [data-none]) { display: grid; }";
  onTestFinished(() => css.remove());
});

describe("A reply in Needs you", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: new Date("2026-12-22T00:00:00Z") });
    localStorage.clear();
  });
  afterEach(() => { vi.useRealTimers(); });

  it("sends the text shown after the wait, and leaves a line that links to it", async () => {
    const page = await open(() => page.sent());
    expect(page.el.querySelector(".reply-draft")!.textContent).toBe(DRAFT);
    button(page.el, "Send").click();
    expect(labels(page.el.querySelector(".reply-foot")!)).toEqual(["Undo", "Open in Slack"]);
    await wait(4900);
    expect(page.sends).toEqual([]);
    await wait(200);
    expect(page.sends).toEqual([{ text: DRAFT, seen: "s1" }]);
    const line = page.el.querySelector(".needs-done")!;
    expect(line.textContent).toBe("Sent to Priya in #studioEdit or delete in Slack");
    expect(line.querySelector("a")!.getAttribute("href")).toBe(LINK);
    expect(page.el.querySelector(".reply-card")).toBeNull();
  });

  it("goes on to the next card once it is sent, with the draft in full and no Tomorrow meanwhile", async () => {
    const page = await open(() => page.sent(), false, [{ kind: "to_start", id: "e9", at: "2026-12-21T07:00:00Z", workflow_id: "w9", workflow_name: "Weekly review", page_id: null }]);
    await wait(600);
    const place = () => page.el.querySelector(".needs-head [role=status]")!.textContent;
    expect(place()).toBe("1 of 2");
    expect(page.el.querySelector(".reply-draft")!.textContent).toBe(DRAFT);
    expect(button(page.el, "Tomorrow")).toBeTruthy();
    await vi.waitFor(() => expect(button(page.el, "Send").disabled).toBe(false));
    button(page.el, "Send").click();
    expect(button(page.el, "Tomorrow")).toBeUndefined();
    await wait(5100);
    expect(page.sends).toHaveLength(1);
    expect(place()).toBe("1 of 1");
    expect(page.el.querySelector(".needs-done")!.textContent).toBe("Sent to Priya in #studioEdit or delete in Slack");
    expect(document.activeElement?.textContent).toContain("Weekly review");
  });

  it("sends nothing after Undo, a closed page or a lost connection during the wait", async () => {
    const page = await open(() => page.sent());
    for (const stop of [
      () => button(page.el, "Undo").click(),
      () => window.dispatchEvent(new Event("pagehide")),
      () => window.dispatchEvent(new Event("offline"))
    ]) {
      button(page.el, "Send").click();
      await wait(3000);
      stop();
      await wait(20000);
      expect(page.sends).toEqual([]);
      expect(page.el.querySelector(".reply-draft")!.textContent).toBe(DRAFT);
    }
    expect(page.el.querySelector(".reply-status")!.textContent).toBe("Not sent. The connection dropped.");
    expect(button(page.el, "Try again").disabled).toBe(true);
    window.dispatchEvent(new Event("online"));
    expect(button(page.el, "Try again").disabled).toBe(false);
  });

  it("keeps the wait and its Undo in a notice once the tab is left", async () => {
    const page = await open(() => page.sent());
    button(page.el, "Send").click();
    await wait(1000);
    page.leave();
    await wait(0);
    expect(note()!.textContent).toBe("Sending to Priya in #studio" + "Undo");
    button(note()!, "Undo").click();
    expect(note()!.textContent).toBe("Not sent to Priya in #studio" + "Open");
    await wait(20000);
    expect(page.sends).toEqual([]);

    page.show();
    await vi.waitFor(() => expect(button(page.el, "Send").disabled).toBe(false));
    button(page.el, "Send").click();
    page.leave();
    await wait(5100);
    expect(page.sends).toHaveLength(1);
    expect(note()!.textContent).toBe("Sent to Priya in #studio");
  });

  it("shows the notice of a wait while the timeline hides the card, and takes it back with the card", async () => {
    const page = await open(() => page.sent());
    page.leave();
    const [hidden, setHidden] = createSignal(false);
    onTestFinished(render(() => <NeedsYou store={page.store} nav={{ go: vi.fn() } as unknown as Nav} hidden={hidden()} />, page.el));
    await vi.waitFor(() => expect(button(page.el, "Send").disabled).toBe(false));
    button(page.el, "Send").click();
    await wait(1000);
    expect(note()).toBeNull();
    setHidden(true);
    await wait(0);
    expect(note()!.textContent).toBe("Sending to Priya in #studio" + "Undo");
    setHidden(false);
    await wait(0);
    expect(note()?.textContent ?? "").toBe("");
    button(page.el, "Undo").click();
  });

  it("keeps the notice's Undo through Escape and other notices, for the whole wait", async () => {
    const { notice, clearNote } = await import("../src/notify");
    const page = await open(() => page.sent());
    button(page.el, "Send").click();
    page.leave();
    await wait(0);
    const undo = button(note()!, "Undo");
    expect(labels(note()!)).toEqual(["Undo"]);
    fireEvent.keyDown(undo, { key: "Escape" });
    notice({ kind: "failed", text: "Not saved" });
    notice({ text: "Task done", action: { label: "View", run: () => {} } });
    expect(note()!.textContent).toBe("Task doneView" + "Sending to Priya in #studioUndo");
    note()!.querySelector<HTMLElement>('[aria-label="Dismiss"]')!.click();
    clearNote();
    notice({ text: "Saved" });
    await wait(4900);
    // The same button, so a press on it is never cut off.
    expect(button(note()!, "Undo")).toBe(undo);
    expect(note()!.textContent).toBe("Sending to Priya in #studioUndo");
    undo.click();
    await wait(20000);
    expect(note()).toBeNull();
    expect(page.sends).toEqual([]);
  });

  it("cancels a waiting message on Ctrl+Z before it undoes a change", async () => {
    const { undoLast, undoNote } = await import("../src/notify");
    const page = await open(() => page.sent());
    const undone = vi.fn();
    undoNote("Task done", undone);
    button(page.el, "Send").click();
    await undoLast();
    await wait(20000);
    expect(page.sends).toEqual([]);
    expect(undone).not.toHaveBeenCalled();

    button(page.el, "Send").click();
    await wait(5100);
    expect(page.sends).toHaveLength(1);
    await undoLast();
    expect(undone).toHaveBeenCalledOnce();
  });

  it("keeps the focus in the card when the wait ends and when the answer comes", async () => {
    let answer!: (r: Response) => void;
    const page = await open(() => new Promise<Response>((done) => (answer = done)));
    button(page.el, "Send").click();
    await vi.waitFor(() => expect(document.activeElement).toBe(button(page.el, "Undo")));
    await wait(5100);
    expect(document.activeElement).toBe(page.el.querySelector(".reply-card"));
    answer(page.json({ error: "Slack is busy.", action: page.update({}) }, 422));
    await wait(0);
    await vi.waitFor(() => expect(button(page.el, "Try again")).toBeTruthy());
    expect(document.activeElement).toBe(button(page.el, "Try again"));
  });

  it("shows the message it answers under the member's own, and can't send without a name", async () => {
    const page = await open(() => page.sent());
    const mine = { ...said("3", "Let me check."), name: "Ash", mine: true };
    page.service.thread = thread("s2", said("1", "Hi"), said("2", "Does Friday work?"), mine);
    page.leave();
    page.show();
    await vi.waitFor(() => expect([...page.el.querySelectorAll(".reply-said")].map((m) => [m.querySelector("b")!.textContent, m.querySelector(".reply-text")!.textContent]))
      .toEqual([["Priya", "Does Friday work?"], ["You", "Let me check."]]));

    page.service.thread = { ...page.service.thread, person: null, channel: null };
    page.leave();
    page.show();
    await vi.waitFor(() => expect(page.el.querySelector(".reply-status")!.textContent).toBe("Slack didn’t say who this goes to."));
    expect(labels(page.el.querySelector(".reply-foot")!)).toEqual(["Open in Slack", "Edit", "Dismiss"]);
  });

  it("shows at once, then with the names people show, in the card and the notices, and keeps the first ones when that fails", async () => {
    const full = { ...thread("s2", said("1", "Does Friday work?")), names: true };
    const shown = { ...full, person: "priyaprints", names: false, messages: [{ ...full.messages[0], name: "priyaprints" }] };
    for (const answered of [true, false]) {
      const t = await open(() => t.sent());
      let answer!: (r: Response) => void;
      t.service.named = () => new Promise((done) => { answer = done; });
      t.leave();
      t.service.thread = full;
      await loadConversation(t.store, t.id);
      t.show();
      await vi.waitFor(() => expect(t.el.querySelector(".reply-title")!.textContent).toBe("Reply to Priya in #studio"));
      await vi.waitFor(() => expect(button(t.el, "Send").disabled).toBe(false));
      answer(answered ? t.json(shown) : t.json({}, 500));
      const name = answered ? "priyaprints" : "Priya";
      await vi.waitFor(() => expect(t.el.querySelector(".reply-title")!.textContent).toBe(`Reply to ${name} in #studio`));
      expect(t.el.querySelector(".reply-said b")!.textContent).toBe(name);
      // Read again, it keeps them without another request.
      if (answered) t.service.named = () => { throw new Error("asked twice"); };
      await loadConversation(t.store, t.id);
      expect(t.el.querySelector(".reply-title")!.textContent).toBe(`Reply to ${name} in #studio`);
      t.leave();
    }
  });

  it("offers to read the conversation again when that failed, without sending, also after an unconfirmed send", async () => {
    const refusal = { error: "Slack couldn’t be reached.", code: "unreachable" };
    const page = await open(() => {
      page.service.refusal = refusal;
      page.unconfirm("2026-12-22T00:00:05Z");
      return Promise.reject(new TypeError("Failed to fetch"));
    });
    const foot = () => labels(page.el.querySelector(".reply-foot")!);
    const status = () => page.el.querySelector(".reply-status")!.textContent;
    page.service.refusal = refusal;
    page.leave();
    page.show();
    await vi.waitFor(() => expect(status()).toBe("Slack couldn’t be reached."));
    expect(foot()).toEqual(["Try again", "Edit", "Dismiss", "Open in Slack"]);
    page.service.refusal = undefined;
    button(page.el, "Try again").click();
    await vi.waitFor(() => expect(button(page.el, "Send")?.disabled).toBe(false));
    await wait(20000);
    expect(page.sends).toEqual([]);

    button(page.el, "Send").click();
    await wait(5100);
    await vi.waitFor(() => expect(foot()).toEqual(["Open in Slack", "Reload", "Dismiss"]));
    expect(status()).toMatch(/it may have been sent\..* Slack couldn’t be reached\.$/);
    page.service.refusal = undefined;
    button(page.el, "Reload").click();
    await vi.waitFor(() => expect(button(page.el, "Send again")?.disabled).toBe(false));
    await wait(20000);
    expect(page.sends).toHaveLength(1);
  });

  it("offers Reconnect once the service is disconnected, and says Not sent only after a send", async () => {
    const refusal = { error: "Slack was disconnected.", code: "gone" };
    const page = await open(() => page.json(refusal, 409));
    button(page.el, "Send").click();
    await wait(5100);
    const status = () => page.el.querySelector(".reply-status")!.textContent;
    await vi.waitFor(() => expect(status()).toBe("Not sent. Slack was disconnected."));
    expect(labels(page.el.querySelector(".reply-foot")!)).toEqual(["Reconnect", "Edit", "Dismiss", "Open in Slack"]);

    page.service.refusal = refusal;
    page.leave();
    page.show();
    await vi.waitFor(() => expect(status()).toBe("Slack was disconnected."));
    expect(button(page.el, "Reconnect")).toBeTruthy();
  });

  it("shows a newer message and sends only on a second press", async () => {
    const newer = thread("s2", said("1", "Does Friday work?"), said("2", "Actually, Monday."));
    const page = await open((n) => (n === 1 ? page.json({ error: "There is a newer message.", code: "newer", thread: newer, action: page.update({}) }, 409) : page.sent()));
    button(page.el, "Send").click();
    await wait(5100);
    expect([...page.el.querySelectorAll(".reply-text")].map((p) => p.textContent)).toEqual(["Actually, Monday."]);
    expect(page.el.querySelector(".reply-status")!.textContent).toBe("Not sent. There’s a newer message.");
    await wait(60000);
    expect(page.sends).toHaveLength(1);
    expect(labels(page.el.querySelector(".reply-foot")!)).toEqual(["Edit", "Send anyway", "Dismiss", "Open in Slack"]);
    button(page.el, "Edit").click();
    const field = page.el.querySelector<HTMLTextAreaElement>(".reply-field")!;
    expect(labels(page.el.querySelector(".reply-foot")!)).toEqual(["Send anyway", "Save"]);
    fireEvent.input(field, { target: { value: "Monday works." } });
    expect(labels(page.el.querySelector(".reply-foot")!)).toEqual(["Send", "Save", "Restore draft"]);
    fireEvent.input(field, { target: { value: DRAFT } });
    button(page.el, "Send anyway").click();
    await wait(5100);
    expect(page.sends[1]).toEqual({ text: DRAFT, seen: "s2" });
  });

  it("never repeats a send without an answer by itself", async () => {
    const started_at = "2026-12-22T00:00:05Z";
    const page = await open((n) => {
      if (n > 1) return page.sent();
      page.unconfirm(started_at);
      return Promise.reject(new TypeError("Failed to fetch"));
    });
    button(page.el, "Send").click();
    await wait(5100);
    expect(page.el.querySelector(".reply-status")!.textContent).toContain("Slack didn’t confirm this message, so it may have been sent.");
    await wait(600000);
    expect(page.sends).toHaveLength(1);
    button(page.el, "Send again").click();
    await wait(5100);
    expect(page.sends[1]).toEqual({ text: DRAFT, seen: "s1", again: started_at });
  });

  it("keeps what is being typed through a sync, and changes only the text", async () => {
    const page = await open(() => page.sent());
    button(page.el, "Edit").click();
    const field = page.el.querySelector<HTMLTextAreaElement>(".reply-field")!;
    fireEvent.input(field, { target: { value: "Monday works." } });
    page.store.changed();
    expect(page.el.querySelector(".reply-field")).toBe(field);
    button(page.el, "Send").click();
    await wait(5100);
    expect(page.edits).toEqual([{ channel_id: "C1", thread_ts: "1766350000.000100", message: "Monday works." }]);
    expect(page.sends).toEqual([{ text: "Monday works.", seen: "s1" }]);
  });

  it("sends nothing once its task is deleted during the wait", async () => {
    const page = await open(() => page.sent());
    const action = page.store.ai.actions.get(page.id)!;
    page.store.ai.set({ ...action, reply: { ...action.reply!, task_id: "t9" } });
    page.store.tasks.set("t9", { id: "t9", title: "Reply to Priya", status: "inbox" } as unknown as Task);
    button(page.el, "Send").click();
    page.store.tasks.delete("t9");
    vi.spyOn(page.store, "heldBack").mockImplementation((id) => id === "t9");
    await wait(20000);
    expect(page.sends).toEqual([]);
  });

  it("sends nothing when other words were saved on another device during the wait", async () => {
    const page = await open(() => page.sent());
    button(page.el, "Send").click();
    const action = page.store.ai.actions.get(page.id)!;
    page.store.ai.set({ ...action, arguments: { ...action.arguments, message: "Monday works." }, reply: { ...action.reply!, text: "Monday works." } });
    await wait(20000);
    expect(page.sends).toEqual([]);
    expect(page.edits).toEqual([]);
    expect(page.el.querySelector(".reply-draft")!.textContent).toBe("Monday works.");
    expect(page.el.querySelector(".reply-status")!.textContent).toBe("Not sent. The draft changed.");
  });

  it("saves a mail draft at once, and leaves a line that opens it", async () => {
    const page = await open(() => page.sent(), true);
    expect(page.el.querySelector(".reply-title")!.textContent).toBe("Reply to Priya");
    expect(page.el.querySelector(".reply-to")!.textContent).toBe("priya@studio.example · Room");
    expect(labels(page.el.querySelector(".reply-foot")!)).toEqual(["Save draft", "Edit", "Dismiss", "Open in Gmail"]);
    button(page.el, "Save draft").click();
    await wait(0);
    expect(page.sends).toEqual([{ text: DRAFT, seen: "s1" }]);
    const line = page.el.querySelector(".needs-done")!;
    expect(line.textContent).toBe("Draft to Priya savedOpen in Gmail");
    expect(line.querySelector("a")!.getAttribute("href")).toBe(MAIL.link);
  });

  it("says that a draft without an answer may have been saved, and saves again only on a press", async () => {
    const started_at = "2026-12-22T00:00:00Z";
    const page = await open((n) => {
      if (n > 1) return page.sent();
      page.unconfirm(started_at);
      return Promise.reject(new TypeError("Failed to fetch"));
    }, true);
    button(page.el, "Save draft").click();
    await vi.waitFor(() => expect(button(page.el, "Save again")?.disabled).toBe(false));
    expect(page.el.querySelector(".reply-status")!.textContent).toBe("Gmail didn’t confirm this draft, so it may have been saved. Check for it there before you save it again.");
    expect(labels(page.el.querySelector(".reply-foot")!)).toEqual(["Open in Gmail", "Save again", "Dismiss"]);
    await wait(600000);
    expect(page.sends).toHaveLength(1);
    button(page.el, "Save again").click();
    await wait(0);
    expect(page.sends[1]).toEqual({ text: DRAFT, seen: "s1", again: started_at });
  });
});
