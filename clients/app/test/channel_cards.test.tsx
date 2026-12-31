// @vitest-environment jsdom
import { describe, expect, it, onTestFinished } from "vitest";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { channelsOf, type Finished, type Question } from "../src/channels";
import { planItem, workItem, type Item, type Kind } from "../src/channel_sets";
import { WaitingCard } from "../src/screens/channel_cards";
import { fakeServer, memoryStorage } from "./fake_server.js";

const plan = (id: string) => planItem({ id, kind: "plan", at: `2026-12-30T09:0${id}:00Z`, channel: "general", thread: `t${id}`, task: { id: `t${id}`, title: `Task ${id}` }, agent: "Codex", text: `Plan ${id}`, reason: "Order it", choices: ["Approved"], suggested: null, standing: null, blocked: false, state: "waiting", version: 1, for_you: true, undo: false, answer: null } satisfies Question);
const work = (id: string, why = "passed") => workItem({ id, version: 3, task_id: `t${id}`, title: `Task ${id}`, channel: "general", at: `2026-12-30T09:0${id}:00Z`, agent: "Codex", said: "", checker: "Gemini CLI", why, wrong: null, recommend: null, by_member: false } satisfies Finished);
const soon = () => new Promise((done) => setTimeout(done, 20));

// A card in the chat. `changed`: the task changed, so an answer needs its `task_version`.
async function open(kind: Kind, first: Item[], changed = false) {
  const server = fakeServer({});
  const sent: { id: string; body: any }[] = [];
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: (async (url: string, init: RequestInit = {}) => {
    const id = /\/channels\/checks\/(.+)$/.exec(String(url))?.[1];
    if (!id) return server.fetch(url, init);
    const body = JSON.parse(String(init.body));
    sent.push({ id, body });
    const refuses = changed && !body.task_version;
    return new Response(JSON.stringify(refuses ? { error: "The task changed.", changes: [{ field: "notes" }], task_version: "v2" } : {}), { status: refuses ? 409 : 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch });
  await store.refresh();
  const [items, setItems] = createSignal(first);
  const show = (inThread: boolean, items: () => Item[]) => {
    const el = document.body.appendChild(document.createElement("div"));
    const end = render(() => <WaitingCard store={store} channels={channelsOf(store)} kind={kind} channel="general" items={items()} inThread={inThread} />, el);
    onTestFinished(() => { end(); el.remove(); });
    return el;
  };
  const el = show(false, items);
  const button = (text: RegExp) => [...el.querySelectorAll("button")].find((b) => text.test(b.textContent!))!;
  return { sent, setItems, thread: (item: Item) => show(true, () => [item]), el, button, ticks: () => [...el.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].map((box) => box.checked) };
}

describe("a card in the chat", () => {
  it("gives a plan that comes while it is open no tick, also when its thread shows it first", async () => {
    const card = await open("plans", [plan("1"), plan("2")]);
    card.thread(plan("3"));
    card.setItems([plan("1"), plan("2"), plan("3")]);
    expect(card.ticks()).toEqual([true, true, false]);
    expect(card.button(/^Approve/).textContent).toBe("Approve 2");
  });

  it("doesn't send the last row that is left without a tick", async () => {
    const card = await open("check", [work("1"), work("2", "failed")]);
    card.button(/^Move 1/).click();
    await soon();
    card.setItems([work("2", "failed")]);
    expect(card.ticks()).toEqual([false]);
    expect(card.button(/^Move/).disabled).toBe(true);
    expect(card.sent.map((one) => one.id)).toEqual(["1"]);
  });

  it("says once that an agent stopped, under the title, and has Reply as the filled button", async () => {
    const card = await open("check", [work("1", "stopped")]);
    const text = card.el.textContent!;
    expect(text.startsWith("Task 1")).toBe(true);
    expect(text.match(/stopped/g)).toHaveLength(1);
    expect([...card.el.querySelectorAll(".needs-actions button")].map((b) => [b.textContent, b.getAttribute("data-variant")])).toEqual([["Reply", "default"], ["Move to Done", "ghost"]]);
  });

  it("sends a task that changed only for a press after the change could be read", async () => {
    const card = await open("check", [work("1")], true);
    card.button(/^Move to Done$/).click();
    await soon();
    card.button(/^Move to Done anyway$/).click();
    await soon();
    expect(card.sent).toHaveLength(1);
    await new Promise((done) => setTimeout(done, 520));
    card.button(/^Move to Done anyway$/).click();
    await soon();
    expect(card.sent[1]?.body.task_version).toBe("v2");
  });
});
