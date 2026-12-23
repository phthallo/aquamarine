// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { keysFor } from "../src/collection_keys";
import { aiSuggestionsOn, mistakeChecksOn, saveAiSuggestions, saveMistakeChecks } from "../src/suggest_setting";
import { settingsScreen } from "../src/screens/settings";
import { DayTray } from "../src/screens/today_tray";
import PeopleProposals from "../src/screens/people_proposals";
import { startVoice } from "../src/voice_on";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { preload } from "./preload";

beforeAll(() => preload("ui/voice"));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); startVoice(); });

const PROVIDER = { id: "p1", name: "Anthropic", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };
const nav = { go: vi.fn(), task: vi.fn(), page: vi.fn(), ai: vi.fn() };

// Signs this person in to the workspace "a1" on the same device.
async function signIn(user: string, sealed: boolean) {
  const server = fakeServer({ aiEnabled: true, ai: { providers: [PROVIDER] } });
  server.me.user.id = user;
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const keys = keysFor(store);
  keys.ready = async () => {};
  keys.encrypted = () => sealed;
  return store;
}

it("sends encrypted notes for suggestions only for the person who turned that on", async () => {
  const ada = await signIn("ada", true);
  saveAiSuggestions(ada, true, ["api.anthropic.com"]);
  expect(await aiSuggestionsOn(ada)).toEqual({ on: true, sealed: true });
  expect(await aiSuggestionsOn(await signIn("ben", true))).toEqual({ on: false, sealed: true });
  expect(await aiSuggestionsOn(await signIn("ada", true))).toEqual({ on: true, sealed: true });
});

// The setting was kept for the workspace before it was kept for each person.
it.each([
  ["an \"off\"", { value: "off", hosts: [] }, false],
  ["a \"yes\" to sending encrypted notes", { value: "on", hosts: ["api.anthropic.com"] }, true]
])("keeps suggestions off for each person after %s for the whole workspace", async (_, old, sealed) => {
  localStorage.setItem("aquamarine.ai-note-suggestions.a1", JSON.stringify(old));
  const ada = await signIn("ada", sealed);
  expect((await aiSuggestionsOn(ada)).on).toBe(false);
  saveAiSuggestions(ada, true, ["api.anthropic.com"]);
  expect((await aiSuggestionsOn(ada)).on).toBe(true);
  expect((await aiSuggestionsOn(await signIn("ben", sealed))).on).toBe(false);
});

it("points out mistakes as each person chose, and not where they were turned off for the whole workspace", async () => {
  const ada = await signIn("ada", false);
  saveMistakeChecks(ada, false);
  const ben = await signIn("ben", false);
  expect([mistakeChecksOn(ada), mistakeChecksOn(ben)]).toEqual([false, true]);

  localStorage.clear();
  localStorage.setItem("aquamarine.mistake-checks.a1", "off");
  saveMistakeChecks(ada, true);
  expect([mistakeChecksOn(ada), mistakeChecksOn(ben)]).toEqual([true, false]);
});

// Settings, Behaviour, with "Check with AI".
async function openSettings(store: Store) {
  const { el } = settingsScreen(store, "behaviour");
  document.body.append(el);
  const toggle = () => [...el.querySelectorAll(".row")].find((r) => r.querySelector("label")?.textContent === "Check with AI")?.querySelector<HTMLInputElement>('input[role="switch"]');
  await waitFor(() => expect(toggle()).toBeTruthy());
  return { toggle: () => toggle()!, close: () => el.remove() };
}

it("asks before sending notes that were encrypted after suggestions were turned on", async () => {
  const ada = await signIn("ada", false);
  const { toggle, close } = await openSettings(ada);
  await waitFor(() => expect(toggle().checked).toBe(true));
  fireEvent.click(toggle());
  await waitFor(() => expect(toggle().checked).toBe(false));
  fireEvent.click(toggle());
  await waitFor(() => expect(toggle().checked).toBe(true));
  expect(await aiSuggestionsOn(ada)).toEqual({ on: true, sealed: false });
  close();
  keysFor(ada).encrypted = () => true;
  expect(await aiSuggestionsOn(ada)).toEqual({ on: false, sealed: true });
});

it("asks about encrypted notes when the switch is pressed before the keys have loaded", async () => {
  const ada = await signIn("ada", true);
  let loaded!: () => void;
  const loading = new Promise<void>((resolve) => { loaded = resolve; });
  keysFor(ada).ready = () => loading;
  const { toggle, close } = await openSettings(ada);
  fireEvent.click(toggle());
  loaded();
  const allow = await screen.findByText("Turn on");
  expect(await aiSuggestionsOn(ada)).toEqual({ on: false, sealed: true });
  fireEvent.click(allow);
  await waitFor(() => expect(toggle().checked).toBe(true));
  expect(await aiSuggestionsOn(ada)).toEqual({ on: true, sealed: true });
  close();
});

it("asks each person before an answer about people goes to the AI", async () => {
  const host = { peopleRecords: async () => [], peopleEvent: vi.fn(), endPeopleProposal: vi.fn() };
  const proposal = { extensionId: "personal", id: "people", question: "", text: "Grandma Rose", places: [], day: "2026-11-03" };
  const answer = async (user: string) => {
    cleanup();
    const store = await signIn(user, true);
    render(() => <PeopleProposals store={store} host={host as never} proposals={[proposal]} go={() => {}} />);
    await waitFor(() => expect(document.querySelector(".pp-consent, .pp-row")).not.toBeNull());
    return !!document.querySelector(".pp-consent");
  };
  expect(await answer("ada")).toBe(true);
  fireEvent.click(screen.getByText("Allow"));
  await waitFor(() => expect(document.querySelector(".pp-row")).not.toBeNull());
  expect(await answer("ben")).toBe(true);
  expect(await answer("ada")).toBe(false);
});

it("asks each person before the browser's service gets their voice", async () => {
  const start = vi.fn();
  vi.stubGlobal("webkitSpeechRecognition", class { start = start; stop() {} abort() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(navigator, "vendor", "get").mockReturnValue("Apple Computer, Inc.");
  startVoice();
  const speak = async (user: string) => {
    cleanup();
    const store = await signIn(user, false);
    render(() => <DayTray store={store} nav={nav} date={store.today!.date} offset={0} />);
    fireEvent.click(await screen.findByLabelText("Speak"));
  };
  await speak("ada");
  fireEvent.click(screen.getByText("Use voice"));
  expect(start).toHaveBeenCalledTimes(1);
  await speak("ben");
  expect(screen.queryByText("Use voice")).not.toBeNull();
  expect(start).toHaveBeenCalledTimes(1);
  await speak("ada");
  expect(start).toHaveBeenCalledTimes(2);
});
