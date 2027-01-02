import { describe, it, expect, vi } from "vitest";
import { forgetDecision, isDismissed, namesDiffer, planSubject, type Proposed } from "../src/suggest_subject";
import { dismissedElsewhere, noteDecisions, recordDecision, UNDONE_LINE } from "../src/suggest_decisions";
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

  const inMarkdown = (line: string) => ({ ...plan("event", "[call friday 3pm]", "call", `${FRI}T15:00`), about: planSubject({ title: "call", starts_at: `${FRI}T15:00` }, line, 0, line.length) });
  it.each<[string, string, Proposed & { rest: string }, boolean]>([
    ["each plan of the line", "gym friday, lunch saturday 1pm", plan("event", "gym friday, [lunch saturday 1pm]", "lunch", "2026-12-26T13:00"), true],
    ["its words when one is hidden as a link", "call Tom friday 3pm", plan("event", "[call \uFFFC friday 3pm]", "call", `${FRI}T15:00`), true],
    ["its words when a hidden link ends in 's", "call Tom's mum friday 3pm", plan("event", "[call \uFFFC's mum friday 3pm]", "call 's mum", `${FRI}T15:00`), true],
    ["its words when one is a link in Markdown", "call Tom Baker friday 3pm", inMarkdown("call [Tom Baker](aquamarine:people/r1) friday 3pm"), true],
    ["a link typed in the line", "read [the spec](https://x.y/z) friday 3pm", plan("event", "[read \uFFFC friday 3pm]", "read", `${FRI}T15:00`), true],
    ["a note linked in the line", "call [[Tom Baker|Tom]] friday 3pm", plan("event", "[call Tom friday 3pm]", "call Tom", `${FRI}T15:00`), true],
    ["the same line again with a hidden link", "call Tom friday 3pm", { ...plan("event", "[call \uFFFC friday 3pm]", "call", `${FRI}T15:00`), rest: "call Tom friday 3pm" }, true],
    ["both of two equal lines", "call Tom friday 3pm", { ...plan("event", "[call Tom friday 3pm]", "call Tom", `${FRI}T15:00`), rest: "call Tom friday 3pm" }, true],
    ["not a line of its own with some of its words", "pack then lunch with Tim and Dana friday 3pm", { ...plan("event", "[lunch with Tim friday 3pm]", "lunch with Tim", `${FRI}T15:00`), rest: "pack then lunch with Tim and Dana friday 3pm" }, false],
    ["a sentence of it beside its other one", "lunch with Tim friday 3pm. Pack for Dana friday 3pm", { ...plan("event", "[lunch with Tim friday 3pm]", "lunch with Tim", `${FRI}T15:00`), rest: ". Pack for Dana friday 3pm" }, true],
    ["not a plan written after it", "buy milk friday 3pm", plan("task", "buy milk friday 3pm, [call the landlord about the leak friday 3pm]", "call the landlord about the leak", `${FRI}T15:00`), false],
    ["not another day", "call Tom friday 3pm", plan("event", "[call \uFFFC monday 3pm]", "call", "2026-12-28T15:00"), false],
    ["not another time", "call Tom friday 3pm", plan("event", "[call \uFFFC friday 5pm]", "call", `${FRI}T17:00`), false],
    ["not a day alone", "call Tom friday 3pm", plan("event", "[friday 3pm]", "", `${FRI}T15:00`), false],
    ["the same plan beside one of another day, when its task had no day yet", "buy milk friday", plan("task", "[buy milk friday], gym saturday", "buy milk", FRI), true],
    ["not small words alone", "call to the bank friday 3pm", plan("event", "[to the friday 3pm]", "", `${FRI}T15:00`), false]
  ])("whose line lost its task to Undo covers %s", (_name, line, now, hidden) => {
    const about = { title: line, day: line === "buy milk friday" ? null : FRI, time: /^(?:gym|buy milk friday$)/.test(line) ? null : "15:00", said: line };
    expect(isDismissed([row({ key: `${UNDONE_LINE}${line}`, kind: "task", text: line, about })], [], now, () => [now.rest])).toBe(hidden);
  });

  it("covers one plan of a sentence, not each, when dismissed by hand", () => {
    const line = "gym friday, lunch saturday 1pm";
    const lunch = plan("event", "gym friday, [lunch saturday 1pm]", "lunch", "2026-12-26T13:00");
    expect(isDismissed([row({ key: `ai|task|${line}`, kind: "task", text: line, about: { title: line, day: FRI, time: null, said: line } })], [], lunch, () => [])).toBe(false);
  });

  it("covers the device's own match on the same words, and the reverse", () => {
    const ai = landlord();
    const device: Proposed = { ...plan("task", "call the landlord [on friday]", "Call the landlord", FRI), key: "local|date|on friday" };
    const other: Proposed = { ...plan("task", "book the vet [on friday]", "Book the vet", FRI), key: "local|date|on friday" };
    const hides = (a: Proposed, b: Proposed) => isDismissed([row(a)], [], b, () => []);
    expect([hides(ai, device), hides(device, ai), hides(device, other)]).toEqual([true, true, false]);

    // A second plan like it, of the same day, while the first is in the note.
    const second = { ...plan("task", "call the landlord on friday\ncall the landlord about parking [on friday]", "Call the landlord about parking", FRI), key: device.key };
    expect(isDismissed([row(device)], [], second, () => [second.rest])).toBe(false);
  });

  it("without a subject, as an earlier build kept it, is matched by its words", () => {
    const old = { ...row(landlord()), data: { key: "ai|task|call the landlord on friday", text: "call the landlord on friday" } };
    const hides = (p: Proposed) => isDismissed([old], [], p, () => []);
    expect(hides(plan("task", "[pls call the landlord on friday]", "Call the landlord", FRI))).toBe(true);
    expect(hides(plan("task", "[call the landlord on monday]", "Call the landlord", "2026-12-28"))).toBe(false);
  });

  it.each([
    ["the AI's", "[fix v2 on friday]", "Fix"],
    ["the device's", "fix v2 [on friday]", "fix v2"]
  ])("whose sentence an earlier build kept without its inline code still hides %s suggestion a week later", (_, note, title) => {
    const kept = plan("task", note, title, FRI);
    const old = row({ ...kept, about: { ...kept.about, said: "fix \uFFFC\uFFFC on friday" } });
    const hides = (p: Proposed) => isDismissed([old], [], p, () => []);
    expect(hides(plan("task", note, title, "2027-01-01"))).toBe(true);
    expect(hides(plan("task", note.replace("friday", "monday"), title, "2026-12-28"))).toBe(false);
  });
});

describe("whether a line names someone or something else than a task", () => {
  it.each<[line: string, task: string, differ: boolean]>([
    ["call tim on friday about the lease and the keys", "call sam about the lease and the keys", true],
    ["Call Tim about the lease", "Call Sam about the lease", true],
    ["lunch with Tom friday", "lunch with Tim", true],
    ["call dan about the lease", "call Dana about the lease", true],
    ["call mum about the lease", "call dad about the lease", true],
    ["call aunt sarah about the lease", "call aunt jane about the lease", true],
    ["call Sam Lee about the lease", "call Sam Smith about the lease", true],
    ["ask dr lee about the results", "ask dr smith about the results", true],
    ["meet sam with the notes", "meet tim with the notes", true],
    ["call tim about sam's lease", "call sam about the lease", true],
    ["call will about the lease", "call sam about the lease", true],
    ["send the notes to Ana", "send the notes to Bob", true],
    ["send tim the lease", "send sam the lease", true],
    ["send tim the lease", "send the lease to sam", true],
    ["talk to tim about the lease", "talk to sam about the lease", true],
    ["speak to tim about the lease", "call sam about the lease", true],
    ["call sam and tim about the lease", "call ana, max & bob about the lease", true],
    ["pay invoice 12 on friday", "pay invoice 13", true],
    // A role or a pronoun may be the person.
    ["call the dentist about my tooth", "call Dr Patel about my tooth", false],
    ["ring the landlord about the leak", "ring sam about the leak", false],
    ["ring landlord about the leak", "ring sam about the leak", false],
    ["call him back about the lease", "call sam about the lease", false],
    ["call mum about the lease", "call sarah about the lease", false],
    // One of several people.
    ["call sam and tim about the lease", "call tim about the lease", false],
    ["call sam & tim about the lease", "call tim about the lease", false],
    ["call sam, max and tim about the lease", "call tim about the lease", false],
    // Words that aren't a person after a verb such as "call".
    ["buy a gift for mum", "buy a gift for her birthday", false],
    ["get the keys from sam", "get keys from the office", false],
    ["pay the power bill", "pay electricity bill", false],
    ["pay off the credit card", "pay credit card", false],
    ["send the CV to Google", "send my Resume to Google", false],
    ["send invoice to sam", "send sam the invoice", false],
    ["email invoice to sam", "email sam the invoice", false],
    // Two letters swapped.
    ["call jhon about the lease", "call john about the lease", false],
    ["call sma about the lease", "call sam about the lease", false],
    // The same person, written another way.
    ["call zaheed about the lease", "call Zahed about the lease", false],
    ["call bob about the lease", "Call Robert about the lease", false],
    ["call sam about the lease", "Call Samantha about the lease", false],
    ["call dave about the lease", "Call David about the lease", false],
    ["call mum about the lease", "Call mother about the lease", false],
    ["call jose about the lease", "Call José about the lease", false],
    ["call sam about the lease", "Call Sam Lee about the lease", false],
    ["call the plumber sam about the leak", "call sam about the leak", false],
    ["call the plumber back about the leak", "call the plumber asap about the leak", false],
    // A name that only one of them has, or in another place.
    ["call about the lease and the keys", "call sam about the lease and the keys", false],
    ["call sam on friday about the lease", "sam lease", false],
    ["email the invoice to sam", "email sam the invoice", false],
    ["remind sam to pay the rent", "remind sam to transfer the rent", false],
    // Days and times are not names or numbers of the plan.
    ["pay invoice 12 on 5 May at 9", "pay invoice 12 by 3pm", false],
    ["call sam at 9 about the lease", "call sam at noon about the lease", false],
    ["submit the essay in 3 days", "submit the essay in 2 weeks", false]
  ])("%s / %s", (line, task, differ) => {
    expect([namesDiffer(line, task), namesDiffer(task, line)]).toEqual([differ, differ]);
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
    expect(isDismissed(noteDecisions(first, "n2")(), dismissedElsewhere(first)(), priya, () => [])).toBe(true);
    await vi.waitFor(() => expect(server.state.decisions).toHaveLength(2));

    const second = await device("subject-2");
    const people = dismissedElsewhere(second);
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
