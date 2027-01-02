// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { keysFor } from "../src/collection_keys";
import { settingsScreen } from "../src/screens/settings";
import PeopleProposals from "../src/screens/people_proposals";
import { agreedHosts, saveAgreedHost } from "../src/suggest_setting";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";

afterEach(() => { cleanup(); document.body.replaceChildren(); localStorage.clear(); });

const CLAUDE = { id: "p1", name: "Anthropic", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };
const ENTRIES = "Send what I write to Anthropic";
const PEOPLE = "Send my answers to Anthropic to find people";

async function signIn(aiProviders = [CLAUDE]) {
  const server = fakeServer({ today: "2026-11-03", aiEnabled: true, pages: [{ id: "p1", title: "2026-11-03", body: "", updated_at: "2026-11-03T10:00:00Z" }] });
  const ai = fakeAi(server, [], { aiProviders });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
  await store.refresh();
  const keys = keysFor(store);
  keys.ready = async () => {};
  keys.encrypted = () => true;
  return { store, runs: () => ai.requests.filter((r) => r.path === "/ai/runs" && r.method === "POST") };
}

// The rows about sent text in Settings, AI, Behaviour.
async function openBehaviour(store: Store) {
  const { el } = settingsScreen(store, "behaviour");
  document.body.append(el);
  await waitFor(() => expect(el.textContent).toContain("Check with AI"));
  const labels = () => [...el.querySelectorAll<HTMLElement>(".row label")].filter((l) => /^Send (what|my) /.test(l.textContent!));
  const names = () => labels().map((l) => l.textContent);
  const checked = () => labels().map((l) => l.closest(".row")!.querySelector<HTMLInputElement>('input[role="switch"]')!.checked);
  const hints = () => labels().map((l) => l.closest(".row")!.querySelector(".hint")?.textContent);
  return { labels, names, checked, hints };
}

it("takes back what the assistant may read, and asks before it allows that again", async () => {
  const { store } = await signIn();
  const chat = store.captureChat;
  const { labels, names, checked } = await openBehaviour(store);
  expect(names()).toEqual([]);

  await chat.send("lunch with Sam");
  chat.allowAi();
  await waitFor(() => expect(names()).toEqual([ENTRIES]));
  expect(checked()).toEqual([true]);

  fireEvent.click(labels()[0]);
  await waitFor(() => expect(checked()).toEqual([false]));
  await chat.send("then a walk");
  expect(chat.messages.at(-1)).toMatchObject({ plain: true, run: null });
  expect(chat.consent).toEqual({ name: "Anthropic", host: "api.anthropic.com" });

  for (const [button, on] of [["Cancel", false], ["Turn on", true]] as const) {
    fireEvent.click(labels()[0]);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("sent without encryption to the server and to Anthropic (api.anthropic.com)");
    fireEvent.click(within(dialog).getByText(button));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(checked()).toEqual([on]);
    expect(agreedHosts(store, "entries")).toEqual(on ? ["api.anthropic.com"] : []);
  }
  store.stop();
});

it("tells two hosts of one name apart by their address, and goes by the address alone where no provider has it", async () => {
  const { store } = await signIn([CLAUDE, { ...CLAUDE, id: "p2", endpoint: "https://proxy.example.com", selected: false }]);
  for (const host of ["api.anthropic.com", "proxy.example.com", "old.example.com"]) saveAgreedHost(store, "entries", host, true);
  saveAgreedHost(store, "people", "api.anthropic.com", true);
  const { names, hints } = await openBehaviour(store);
  expect(names()).toEqual([ENTRIES, ENTRIES, "Send what I write to old.example.com", PEOPLE]);
  expect(hints()).toEqual(["api.anthropic.com", "proxy.example.com", undefined, undefined]);
  store.stop();
});

const RECORD = "people/people/x1";
// What a thread about an encrypted record and a canvas's cards adds to a
// question, and what is left of it without the permission.
const ABOUT = { records: [RECORD], labels: { [RECORD]: "Ana Lima" }, selection: "Rent is due", days: ["2026-11-03"] };
const FOUND = { found_notes: [{ id: "n1", title: "Lease", text: "Ends in May" }] };
const LEFT = { records: [RECORD] };

it.each<[string, (store: Store) => Promise<unknown>]>([
  ["a question that waits for the run before it", async (store) => {
    await store.ai.ask("who is this?", FOUND);
    await store.ai.ask("and this?", FOUND);
    expect(store.ai.thread.queued).toHaveLength(1);
  }],
  ["\"Try again\"", async (store) => {
    await store.ai.ask("who is this?", FOUND);
    await waitFor(() => expect(store.ai.busy).toBe(false));
  }]
])("sends no encrypted text with %s once the permission is taken back", async (name, ask) => {
  const { store, runs } = await signIn();
  saveAgreedHost(store, "entries", "api.anthropic.com", true);
  store.ai.branch({ context: ABOUT, label: "Ana Lima", noteText: true });
  await ask(store);
  expect(runs()[0].body.context).toEqual({ ...ABOUT, ...FOUND });

  saveAgreedHost(store, "entries", "api.anthropic.com", false);
  if (name.includes("Try again")) await store.ai.retry(store.ai.runs[0], {});
  await waitFor(() => expect(runs()).toHaveLength(2));
  expect(runs()[1].body.context).toEqual(LEFT);
  store.stop();
});

it("follows what another tab allowed and took back: a waiting question goes, and an earlier \"Not now\" no longer counts", async () => {
  const { store } = await signIn();
  const chat = store.captureChat;
  const asked = { name: "Anthropic", host: "api.anthropic.com" };
  const elsewhere = (hosts: string[]) => {
    const key = "aquamarine.capture-ai.u1.a1";
    localStorage.setItem(key, JSON.stringify({ terms: 4, hosts }));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  };
  await chat.send("lunch with Sam");
  expect(chat.consent).toEqual(asked);
  elsewhere([asked.host]);
  expect(chat.consent).toBeNull();

  elsewhere([]);
  await chat.send("then a walk");
  chat.declineAi();
  await chat.send("and dinner");
  expect(chat.consent).toBeNull();
  elsewhere([asked.host]);
  elsewhere([]);
  await chat.send("home by nine");
  expect(chat.consent).toEqual(asked);
  store.stop();
});

it("takes back finding people with the AI, apart from what the assistant may read", async () => {
  const { store } = await signIn();
  const host = { peopleRecords: async () => [], peopleEvent: vi.fn(), endPeopleProposal: vi.fn() };
  const proposal = { extensionId: "personal", id: "people", question: "", text: "Grandma Rose", places: [], day: "2026-11-03" };
  const answer = async () => {
    cleanup();
    render(() => <PeopleProposals store={store} host={host as never} proposals={[proposal]} go={() => {}} />);
    await waitFor(() => expect(document.querySelector(".pp-consent, .pp-row")).not.toBeNull());
    return document.querySelector(".pp-consent") ? "asked" : "read";
  };
  expect(await answer()).toBe("asked");
  fireEvent.click(screen.getByText("Allow"));
  expect(await answer()).toBe("read");

  const { labels, names } = await openBehaviour(store);
  await waitFor(() => expect(names()).toEqual([PEOPLE]));
  fireEvent.click(labels()[0]);
  expect(await answer()).toBe("asked");
  store.stop();
});
