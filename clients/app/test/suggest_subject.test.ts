import { describe, it, expect, vi } from "vitest";
import { isDismissed, planSubject, type Proposed } from "../src/suggest_subject";
import { dismissedPeople, forgetDecision, noteDecisions, recordDecision } from "../src/suggest_decisions";
import { isLocal, Store } from "../src/store";
import type { SuggestionDecision, SuggestionSubject } from "../src/types";
import { fakeServer, memoryStorage } from "./fake_server.js";

const row = (p: Proposed): SuggestionDecision => ({ id: "d1", kind: p.kind as SuggestionDecision["kind"], decision: "dismissed", data: { key: p.key, text: p.text, about: p.about }, created_at: "" });

// The task or event read from the words between [ and ] of a note.
function plan(kind: "task" | "event", note: string, title: string, when = ""): Proposed & { rest: string } {
  const from = note.indexOf("[");
  const to = note.indexOf("]") - 1;
  const text = note.replace(/[[\]]/g, "");
  const start = text.lastIndexOf("\n", from - 1) + 1;
  const end = `${text}\n`.indexOf("\n", to);
  const line = text.slice(start, end);
  const quote = text.slice(from, to);
  return {
    key: `ai|${kind}|${quote.toLowerCase()}`, kind, text: quote,
    about: planSubject(kind === "task" ? { title, due_on: when } : { title, starts_at: when }, line, from - start, to - start),
    rest: text.slice(0, start) + text.slice(end)
  };
}

describe("a dismissed task or event", () => {
  const FRI = "2026-12-25";
  const landlord = () => plan("task", "[call the landlord on friday]", "Call the landlord", FRI);
  it.each<[string, Proposed & { rest: string }, Proposed & { rest: string }, boolean]>([
    ["the same words", landlord(), landlord(), true],
    ["a typo fixed", plan("task", "[call teh landlrod friday]", "Call the landlord", FRI), landlord(), true],
    ["words in another order", landlord(), plan("task", "[on friday call the landlord]", "Call the landlord", FRI), true],
    ["an extra clause", landlord(), plan("task", "[call the landlord on friday about the broken heater]", "Call the landlord about the heater", FRI), true],
    ["punctuation and capitals", landlord(), plan("task", "[Call the landlord, on Friday!]", "Call the landlord", FRI), true],
    ["the line moved", landlord(), plan("task", "bought milk\n- [call the landlord on friday]", "Call the landlord", FRI), true],
    ["the line split", plan("task", "[call the landlord and pay the rent friday]", "Call the landlord and pay the rent", FRI), plan("task", "[call the landlord]\npay the rent friday", "Call the landlord"), true],
    ["the day taken out", landlord(), plan("task", "[call the landlord]", "Call the landlord"), true],
    ["the same day on a later date", landlord(), plan("task", "[call the landlord on friday]", "Call the landlord", "2027-01-01"), true],
    ["messy shorthand", plan("task", "[need 2 email prof re essay b4 fri]", "Email the professor about the essay", FRI), plan("task", "[pls email prof re essay fri]", "Email the professor about the essay", FRI), true],
    ["now an event", landlord(), plan("event", "[call the landlord on friday]", "Call the landlord", FRI), true],
    ["another day", landlord(), plan("task", "[call the landlord on monday]", "Call the landlord", "2026-12-28"), false],
    ["a day added", plan("task", "[call the landlord]", "Call the landlord"), landlord(), false],
    ["another time", plan("event", "[lunch with Greg friday 1pm]", "Lunch with Greg", `${FRI}T13:00`), plan("event", "[lunch with Greg friday 2pm]", "Lunch with Greg", `${FRI}T14:00`), false],
    ["another action", landlord(), plan("task", "[pay the landlord on friday]", "Pay the landlord", FRI), false],
    ["another person", plan("event", "[lunch with Greg friday]", "Lunch with Greg", FRI), plan("event", "[lunch with Priya friday]", "Lunch with Priya", FRI), false],
    ["a second plan like it beside the first", landlord(), plan("task", "call the landlord on friday\n[call the landlord on friday again about parking]", "Call the landlord about parking", FRI), false],
    ["a second plan beside the first, since edited", plan("task", "[call Sam]", "Call Sam"), plan("task", "call Sam please\n[call Sam about the party]", "Call Sam about the party"), false],
    ["the first, edited, beside a second plan", plan("task", "[call Sam]", "Call Sam"), plan("task", "[call Sam please]\ncall Sam about the party", "Call Sam"), true],
    ["a name that is also a small word", plan("task", "[call Will]", "Call Will"), plan("task", "[call the bank]", "Call the bank"), false],
    ["the same in small letters", plan("task", "[call will tomorrow]", "Call Will", FRI), plan("task", "[call mum tomorrow]", "Call mum", FRI), false],
    ["a name that is also a month", plan("task", "[text may on friday]", "Text May", FRI), plan("task", "[text the plumber on friday]", "Text the plumber", FRI), false],
    ["that name again, with more said", plan("task", "[text may on friday]", "Text May", FRI), plan("task", "[text may on friday about dinner]", "Text May about dinner", FRI), true],
    ["a short name one letter apart", plan("event", "[lunch with Tom friday]", "Lunch with Tom", FRI), plan("event", "[lunch with Tim friday]", "Lunch with Tim", FRI), false],
    ["one word, then more said after it", plan("event", "[Dentist friday]", "Dentist", FRI), plan("event", "[Dentist friday about the crown]", "Dentist about the crown", FRI), true],
    ["one word, then who with", plan("event", "[gym friday]", "gym", FRI), plan("event", "[gym friday with Sam]", "gym with Sam", FRI), true],
    ["one word, then its longer name", plan("event", "[dentist friday]", "dentist", FRI), plan("event", "[dentist appointment friday]", "dentist appointment", FRI), true],
    ["one word that another plan only mentions", plan("event", "[dentist friday]", "dentist", FRI), plan("task", "[pay the dentist friday]", "Pay the dentist", FRI), false],
    ["an action alone, then what it is for", plan("task", "[call friday]", "Call", FRI), plan("task", "[call the bank friday]", "Call the bank", FRI), false],
    ["a meeting alone, then with whom", plan("event", "[meet friday]", "Meet", FRI), plan("event", "[meet the accountant friday]", "Meet the accountant", FRI), false]
  ])("%s", (_name, dismissed, now, hidden) => {
    expect(isDismissed([row(dismissed)], [], now, () => [now.rest])).toBe(hidden);
  });

  it("covers the device's own match on the same words, and the reverse", () => {
    const ai = landlord();
    const device: Proposed = { ...plan("task", "call the landlord [on friday]", "Call the landlord", FRI), key: "local|date|on friday" };
    const other: Proposed = { ...plan("task", "book the vet [on friday]", "Book the vet", FRI), key: "local|date|on friday" };
    const hides = (a: Proposed, b: Proposed) => isDismissed([row(a)], [], b, () => []);
    expect([hides(ai, device), hides(device, ai), hides(device, other)]).toEqual([true, true, false]);
  });

  it("without a subject, as an earlier build kept it, is matched by its words", () => {
    const old = { ...row(landlord()), data: { key: "ai|task|call the landlord on friday", text: "call the landlord on friday" } };
    const hides = (p: Proposed) => isDismissed([old], [], p, () => []);
    expect(hides(plan("task", "[pls call the landlord on friday]", "Call the landlord", FRI))).toBe(true);
    expect(hides(plan("task", "[call the landlord on monday]", "Call the landlord", "2026-12-28"))).toBe(false);
  });
});

describe("a dismissed person, link or note", () => {
  const named = (kind: string, text: string, about: SuggestionSubject = { names: [text] }): Proposed => ({ key: `ai|${kind}|${text.toLowerCase()}`, kind, text, about });
  it.each<[string, Proposed, Proposed, boolean, boolean]>([
    ["the same name in another sentence", named("person", "Priya"), named("person", "Priya"), true, true],
    ["a first name after the full one", named("person", "Priya Shah"), named("person", "priya"), true, false],
    ["a typo in a long name", named("person", "Priya"), named("person", "Pryia"), true, false],
    ["another person", named("person", "Priya"), named("person", "Greg"), false, false],
    ["one now in People", named("person", "Priya"), named("person", "Priya", { names: ["Priya"], record: "people/p1" }), true, false],
    ["the device's match on the same record", named("person", "Priya", { names: ["Priya"], record: "people/p1" }), named("link", "P. Shah", { names: ["P. Shah"], record: "people/p1" }), true, false],
    ["another record of that name", named("link", "Priya", { names: ["Priya"], record: "people/p1" }), named("link", "Priya", { names: ["Priya"], record: "people/p2" }), true, false],
    ["a note whose title only starts the same", named("note", "Trip"), named("note", "Trip budget"), false, false]
  ])("%s", (_name, dismissed, now, here, elsewhere) => {
    expect(isDismissed([row(dismissed)], [], now, () => [])).toBe(here);
    // The same dismissal, made in another note.
    expect(isDismissed([], [row(dismissed)], now, () => [])).toBe(elsewhere);
  });

  it("is dismissed in every note on every device until taken back in any of them", async () => {
    const server = fakeServer({ pages: ["n1", "n2"].map((id) => ({ id, title: id, body: "", updated_at: "2026-11-01T10:00:00Z" })) });
    // Decisions are held per account for the session, so another account id
    // stands in for another device.
    const device = async (account: string) => {
      const store = new Store(memoryStorage({ server: "https://s", token: "tok", account }), { fetch: server.fetch });
      await store.refresh();
      return store;
    };
    const first = await device("subject-1");
    const dismiss = (name: string, record: string | null) => recordDecision(first, "n1", "person", "dismissed", { key: `ai|person|${name}`, text: name, about: { names: [name], record } });
    dismiss("Priya", null);
    dismiss("Greg", "people/g1");
    const priya = named("person", "Priya");
    expect(isDismissed(noteDecisions(first, "n2")(), dismissedPeople(first)(), priya, () => [])).toBe(true);
    await vi.waitFor(() => expect(server.state.decisions).toHaveLength(2));

    const second = await device("subject-2");
    const people = dismissedPeople(second);
    await vi.waitFor(() => expect(people().map((d) => d.data?.text)).toEqual(["Priya"]));
    forgetDecision(second, "n2", people()[0]);
    expect(people()).toEqual([]);
    await vi.waitFor(() => expect(server.state.decisions.map((d: SuggestionDecision) => d.data?.text)).toEqual(["Greg"]));
  });
});

describe("dismissals made without the server", () => {
  const start = async (account: string) => {
    const server = fakeServer({ pages: [{ id: "n1", title: "n1", body: "", updated_at: "2026-11-01T10:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account }), { fetch: server.fetch });
    await store.refresh();
    const dismiss = (page: string, text: string) => recordDecision(store, page, "task", "dismissed", { key: `ai|task|${text}`, text });
    const kept = () => server.state.decisions.map((d: SuggestionDecision) => [d.page_id, d.data?.text]);
    return { server, store, dismiss, kept };
  };
  const texts = (list: SuggestionDecision[]) => list.map((d) => d.data?.text);

  it("are sent once the note is on the server, and stay with it under its new id", async () => {
    const { server, store, dismiss, kept } = await start("offline-1");
    server.state.down = true;
    const made = store.createPage("New", "call sam");
    expect(isLocal(made.id)).toBe(true);
    dismiss(made.id, "call sam");
    dismiss("n1", "pay rent");
    await store.sync();
    expect(kept()).toEqual([]);
    server.state.down = false;
    await store.sync();
    const id = store.serverId(made.id);
    await vi.waitFor(() => expect(kept().sort()).toEqual([["n1", "pay rent"], [id, "call sam"]].sort()));
    expect(texts(noteDecisions(store, id)())).toEqual(["call sam"]);
  });

  it("read what other devices decided once the connection returns, or the window is back after a while", async () => {
    const { server, store, dismiss } = await start("offline-2");
    const list = noteDecisions(store, "n1");
    dismiss("n1", "pay rent");
    await vi.waitFor(() => expect(server.state.decisions).toHaveLength(1));
    const other = (id: string, text: string) => server.state.decisions.push({ id, page_id: "n1", kind: "task", decision: "dismissed", data: { key: text, text }, created_at: "" });
    server.state.down = true;
    await store.sync();
    other("o1", "call sam");
    server.state.down = false;
    await store.sync();
    await vi.waitFor(() => { expect(texts(list())).toEqual(["call sam", "pay rent"]); });
    other("o2", "book flights");
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 60_000);
    window.dispatchEvent(new Event("focus"));
    now.mockRestore();
    await vi.waitFor(() => { expect(texts(list())).toEqual(["book flights", "call sam", "pay rent"]); });
  });
});
