// @vitest-environment jsdom
import { expect, it, onTestFinished, vi } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { takeBackTasks } from "../src/answer_sheet";
import { addDays } from "../src/calendar";
import { Sheet } from "../src/screens/answer_sheet";
import type { AiRun, AnswerSheet } from "../src/types";
import { dayOf } from "../src/zone";
import { fakeServer, memoryStorage } from "./fake_server.js";

const taskId = (n: number) => `0b6f3a52-7c1d-4e8a-9f20-00000000000${n}`;
const THINGS = ["Folding table", "Signs", "Lamp"];

// A sheet whose three things were added as tasks in an earlier visit.
async function open() {
  const day = (n: number) => addDays(dayOf(new Date(), "UTC"), n);
  const task = (n: number) => ({ id: taskId(n), title: THINGS[n - 1], due_on: day(8), status: "inbox", position: n, tags: [], created_at: new Date().toISOString() });
  const server = fakeServer({ tasks: [task(1), { ...task(2), priority: 2 }] });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), {
    fetch: (url: RequestInfo | URL, init?: RequestInit) => (String(url).endsWith("/ai/runs/r1/sheet") ? Promise.resolve(Response.json(sheet)) : server.fetch(url, init))
  });
  const sheet: AnswerSheet = {
    type: "sheet", v: 5, title: "Plant fair",
    choice: { question: "Which day?", label: "", options: [{ id: "p1", date: day(9) }, { id: "p2", date: day(12) }] },
    list: { title: "Bring", items: THINGS.map((text, i) => ({ id: `p${i + 3}`, text, task: taskId(i + 1) })) },
    tasks: { days_before: 1 }, picks: { choice: { value: "p1", at: 1, press: "a" } }, added: [["p3", "p4", "p5"]]
  };
  const run = { id: "r1", conversation_id: "r1", prompt: "Plan it", reply: "", status: "done", error: null, question: null, actions: [], created_at: new Date().toISOString(), blocks: [sheet] } as unknown as AiRun;
  await store.refresh();
  onTestFinished(() => store.stop());
  const sent = (method: string) => server.state.requests.filter((r) => r.method === method && r.path.startsWith("/tasks/")).map((r) => [r.path.slice(7), r.body]);
  return { server, store, sheet, run, day, task, sent };
}

it("takes back only the tasks that are as the sheet made them, after a reload", async () => {
  const { server, store, run, task, sent } = await open();
  server.state.tasks.push(task(3));
  const press = vi.spyOn(store, "pressSheet");
  await takeBackTasks(store, run);
  await vi.waitFor(() => expect(press.mock.calls.map(([, p]) => p)).toMatchObject([{ remove: { p3: 0 } }]));
  expect(sent("DELETE").map(([id]) => id)).toEqual([taskId(1)]);
});

it("moves the added tasks once when a reply changes the day", async () => {
  const { store, sheet, run, day, sent } = await open();
  await store.updateTask(taskId(2), { due_on: day(3) });
  const el = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <><Sheet store={store} run={run} /><Sheet store={store} run={run} /></>, el);
  onTestFinished(() => { dispose(); el.remove(); });
  const { title, picks } = sheet;
  store.sheets.set("r1", { ...sheet, v: 6, picks: { choice: { value: "p2", at: 2, press: "reply" } }, last: { id: "reply", was: { title, picks: picks! } } });
  store.changed();
  await vi.waitFor(() => expect(store.tasks.get(taskId(1))!.due_on).toBe(day(11)));
  await store.flush();
  expect(sent("PATCH")).toMatchObject([[taskId(2), { due_on: day(3) }], [taskId(1), { due_on: day(11) }]]);
});
