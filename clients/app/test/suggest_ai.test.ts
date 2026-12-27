import { describe, it, expect, vi, afterEach, onTestFinished } from "vitest";
import { askLater, keepAskLater } from "../src/ask_later";
import { Store } from "../src/store";
import { countSuggestion, suggestionCounts } from "../src/suggest_setting";
import { memoryStorage } from "./fake_server.js";
import { decide, linkWins } from "../src/suggest_policy";
import { linkBeside, linkBounds, localSameAs, pickCandidates, sentenceTitle, titleBounds } from "../src/suggest_card";
import { datePhrases } from "../src/date_phrases";
import { fromMarkdown } from "../src/editor/markdown_doc";
import { richBlocks } from "../src/editor/suggest_rich";
import { maskText } from "../src/suggestions";
import { eventStart, updateProposal } from "../src/screens/suggest_records";
import { AiSuggester, CHECK_PAUSE_MS, PAUSE_MS, SENTENCE_PAUSE_MS } from "../src/ai_suggest";
import { ApiError } from "../src/api";
import { answerStore, type AnswerStore } from "../src/ai_answers";
import type { AiCandidate, AiSuggestion, AiSuggestionRequest } from "../src/types";
import type { Block } from "../src/suggestions";

describe("suggestion policy", () => {
  it("shows at a settle point what it holds back mid-sentence, and the setting always wins", () => {
    const at = (moment: "settle" | "typing", autonomy: "off" | "suggest" | "auto" = "suggest", p = 0.4) => decide({ kind: "task", p, autonomy, moment });
    expect(at("settle")).toBe("show");
    expect(at("typing")).toBe("hide");
    expect(at("settle", "off", 1)).toBe("hide");
    expect(at("settle", "suggest", 1)).toBe("show");
  });

  it("applies Auto only when the gain outweighs undoing, which costs more for an event than a link", () => {
    const auto = (kind: "link" | "event" | "person", p: number) => decide({ kind, p, autonomy: "auto", moment: "settle" });
    expect(auto("link", 0.3)).toBe("auto");
    expect(auto("event", 0.3)).toBe("show");
    expect(auto("event", 0.7)).toBe("auto");
    // A new person needs more than an event does.
    expect(auto("person", 0.7)).toBe("show");
    expect(auto("person", 0.9)).toBe("auto");
  });

  // What was skipped decides what shows mid-sentence and what Auto applies,
  // and takes only weak guesses off a finished line.
  it.each([
    ["link", 0.9, { accepted: 0, skipped: 30 }, ["show", "hide", "show"]],
    ["event", 0.5, { accepted: 0, skipped: 30 }, ["show", "hide", "show"]],
    ["event", 0.35, { accepted: 0, skipped: 30 }, ["hide", "hide", "hide"]],
    ["event", 0.35, { accepted: 0, skipped: 0 }, ["show", "hide", "show"]],
    ["event", 0.9, { accepted: 30, skipped: 0 }, ["show", "show", "auto"]],
    ["link", 0.2, { accepted: 30, skipped: 0 }, ["show", "show", "auto"]]
  ] as const)("%s at %d with %o: on a finished line, mid-sentence, on Auto", (kind, p, counts, shown) => {
    const at = (autonomy: "suggest" | "auto", moment: "settle" | "typing") => decide({ kind, p, autonomy, moment, counts });
    expect([at("suggest", "settle"), at("suggest", "typing"), at("auto", "settle")]).toEqual(shown);
  });

  it("counts only the last 30 of a kind on this device, and a run of accepts past them", () => {
    localStorage.clear();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }));
    const count = (times: number, accepted: boolean) => { for (let i = 0; i < times; i++) countSuggestion(store, "event", accepted); };
    count(200, false);
    count(5, true);
    expect(suggestionCounts(store).event).toMatchObject({ accepted: 5, skipped: 25, streak: 5 });
    count(30, true);
    expect(suggestionCounts(store).event).toMatchObject({ accepted: 30, skipped: 0, streak: 35 });
    // An Undo turns the accept it follows into a skip.
    countSuggestion(store, "event", false, { instead: true });
    expect(suggestionCounts(store).event).toMatchObject({ accepted: 29, skipped: 1, streak: 0 });
  });

  it("prefers linking to an existing record once it is likely the same thing", () => {
    expect(linkWins("event", 0.8, 0.7)).toBe(true);
    expect(linkWins("event", 0.8, 0.2)).toBe(false);
  });
});

describe("titles from a sentence", () => {
  it.each([
    ["go ahead, so they rescheduled for tomorrow. The meeting moved", "tomorrow", "they rescheduled"],
    ["- [ ] Call the dentist on Friday", "on Friday", "Call the dentist"],    ["Ask Bob about it on Friday 3pm.", "on Friday 3pm", "Ask Bob about it"],
    ["Lunch with Ada, Bob and Carol at 1pm", "at 1pm", "Lunch with Ada, Bob and Carol"],
    ["finish the report by the end of friday", "friday", "finish the report"],
    ["send the deck at the start of next week", "next week", "send the deck"],
    ["call mum on friday morning", "on friday", "call mum"],
    ["friday morning: call mum", "friday", "call mum"],
    ["friday morning run", "friday", "run"],
    ["write the end of the story friday", "friday", "write the end of the story"],
    ["check in on friday", "on friday", "check in"],
    ["ask what this is for on friday", "on friday", "ask what this is for"],
    ["check in friday", "friday", "check in"],
    ["send the invoice due by friday", "friday", "send the invoice"],
    ["pay rent every friday", "friday", "pay rent"],
    ["Tomorrow.", "Tomorrow", ""],
    // Inline code reads as it is typed: no mark or full stop in it counts.
    ["fix `__init__.py` on friday", "on friday", "fix __init__.py"],
    ["read `v1. notes` on friday", "on friday", "read v1. notes"],
    ["run `a; so b` on friday", "on friday", "run a; so b"],
    ["fix ``a`b`` on friday", "on friday", "fix a`b"],
    ["friday: **`.env`** cleanup", "friday", ".env cleanup"],
    ["fix `a`**`b`** and `c` on friday", "on friday", "fix ab and c"]
  ])("%s", (text, phrase, title) => {
    const from = text.indexOf(phrase);
    expect(sentenceTitle(text, from, from + phrase.length)).toBe(title);
  });

  it.each([
    ["go ahead, so they rescheduled for tomorrow. The meeting moved", "tomorrow", "they rescheduled for tomorrow"],
    ["- [ ] Call the dentist on Friday", "on Friday", "Call the dentist on Friday"],
    ["call the landlord on friday", "on friday", "call the landlord on friday"],
    ["Ask Bob about it on Friday 3pm.", "on Friday 3pm", "Ask Bob about it on Friday 3pm"],
    ["Tomorrow.", "Tomorrow", "Tomorrow"]
  ])("the words a title is made of, with the day: %s", (text, phrase, words) => {
    const from = text.indexOf(phrase);
    const [start, end] = titleBounds(text, from, from + phrase.length);
    expect(text.slice(start, end)).toBe(words);
  });

  // The words a task's link replaces are in braces.
  it.each([
    "{call the landlord} on friday",
    "Tomorrow, {email the venue}.",
    "tomorrow i need to {email the venue}",
    "{finish the report} by the end of friday",
    "{call mum} on friday morning",
    "friday morning: {call mum}",
    "{dentist} friday",
    "{dentist} (friday)",
    "{Ask Bob about it} on Friday 3pm",
    "{call sam on friday about the lease and the keys}",
    "Friday {call sam before monday about it}.",
    "{call **sam on friday** about it}",
    "on friday {call the landlord} before monday",
    "call [[Sam]] on friday {about the lease}",
    "{call sam on friday about the lease}, [[Notes]]",
    "{merge the lazy chunk}",
    "{friday}",
    "**{call mum} on friday**",
    "**friday** {call mum}",
    "read [[Plan]] {notes} on friday",
    "{call} [[Sam]] on friday",
    "{lunch on friday with [@Alice](aquamarine:people/a1)}",
    "{meet with [@Alice](aquamarine:people/a1)} on friday",
    "{[@Alice](aquamarine:people/a1)} friday",
    "{check in} on friday",
    "{check in} friday",
    "{ask what this is for} on friday",
    "{call mum} by sat",
    "{call mum} next friday",
    "{send the invoice} due by friday",
    "{lunch} at 1pm",
    "{dinner with Theo} saturday 7pm",
    "{pay rent} every friday",
    "{gym} every other friday",
    "{fix `_a`} on friday",
    "{between friday}",
    "on friday or monday {call mum}"
  ])("a link leaves a day at either end as text: %s", (marked) => {
    expect(linked(marked)).toBe(marked);
  });

  // What the device calls the record, and the words its link then replaces.
  it.each([
    ["tomorrow morning {call mum}", "call mum"],
    ["tomorrow afternoon {email dad}", "email dad"],
    ["25 dec morning {call mum}", "call mum"],
    ["tomorrow morning {meeting with bob}", "meeting with bob"],
    ["monday morning {standup notes}", "standup notes"],
    ["tomorrow {morning's standup notes}", "morning's standup notes"],
    ["{call mum} tomorrow night", "call mum"],
    ["{call **mum on friday**}", "call mum"],
    ["{call ==mum on friday==}", "call mum"],
    ["{call *mum on friday*}", "call mum"],
    ["**{call mum} on friday**", "call mum"],
    ["{***call mum***} on friday", "call mum"],
    ["{call sam on **friday** about the lease}", "call sam about the lease"],
    ["{buy 2 * 3 boxes} on friday", "buy 2 * 3 boxes"],
    ["{hand in} next week", "hand in"],
    ["{check in} 25 dec", "check in"],
    ["{log in} 25 december", "log in"],
    ["{log on} tomorrow", "log on"],
    ["{carry on} friday", "carry on"],
    ["{log my hours} on friday", "log my hours"],
    ["{finish it} in the next week", "finish it"],
    ["{call mum} on friday, stretch every day", "call mum"],
    ["stretch every day, {call mum} on friday", "call mum"],
    ["| {call mum} on friday | soon |", "call mum"]
  ])("a record's title and link leave out the same words: %s, titled %s", (marked, title) => {
    const text = marked.replace(/[{}]/g, "");
    const [day] = datePhrases(text);
    const own = sentenceTitle(text, day.from, day.to, [day]);
    const [start, end] = titleBounds(text, day.from, day.to, [day]);
    const [from, to] = linkBounds(text.slice(start, end), datePhrases(text.slice(start, end)), [], { text: own, dated: false });
    expect([`${text.slice(0, start + from)}{${text.slice(start + from, start + to)}}${text.slice(start + to)}`, own]).toEqual([marked, title]);
  });

  // The editor draws the record's title in the link, beside the words left out.
  it.each([
    ["{log on} friday", "log on"],
    ["{ask what it is for} friday", "ask what it is for"],
    ["{dentist friday}", "Dentist friday"],
    ["{Friday dentist}", "Friday dentist"],
    ["{dentist on friday}", "Dentist Fri"],
    ["{call mum} on friday", "call mum about friends"]
  ])("a link leaves out no word its record's title repeats: %s, titled %s", (marked, title) => {
    expect(linked(marked, title)).toBe(marked);
  });

  function linked(marked: string, title = "") {
    const text = marked.replace(/[{}]/g, "");
    const notes = [...text.matchAll(/\[\[[^\]]*\]\]/g)].map((m) => ({ from: m.index, to: m.index + m[0].length }));
    const [start, end] = linkBounds(text, datePhrases(maskText(text)), notes, { text: title, dated: datePhrases(title).length > 0 });
    return `${text.slice(0, start)}{${text.slice(start, end)}}${text.slice(end)}`;
  }

  // The task's link is written <words>.
  it.each([
    ["<call the landlord> on friday", "its day"],
    ["<finish the report> by the end of friday", "its day"],
    ["Tomorrow, <email the venue>.", "its day"],
    ["call sam on friday <about the lease>", "its day"],
    ["<dentist>, friday", "its day"],
    ["<gym> every friday", "its day"],
    ["<gym>, dentist friday", "another"],
    ["<gym>. Friday dentist", "another"],
    ["<gym>, friday dentist", "apart"],
    ["dentist friday and <gym>", "apart"]
  ])("a day beside a task's link: %s is %s", (marked, whose) => {
    const text = marked.replace(/<([^>]*)>/, "[$1](aquamarine:aquamarine/task-t1)");
    const day = datePhrases(maskText(text))[0];
    const from = text.indexOf("[");
    const found = linkBeside(text, day.from, day.to, [day, { from, to: text.indexOf(")") + 1, made: true }]);
    expect(!found ? "another" : found.apart ? "apart" : "its day").toBe(whose);
  });

  it.each([
    ["Dentist Tue 29 Dec at 9, haircut Fri", ["Tue 29 Dec at 9", "Fri"], ["Dentist", "haircut"]],
    ["Tuesday dentist, and car wash Friday", ["Tuesday", "Friday"], ["dentist", "car wash"]],
    ["dentist Tue and Fri", ["Tue", "Fri"], ["dentist", "dentist"]],
    ["Tue dentist Fri haircut", ["Tue", "Fri"], ["dentist", "haircut"]],
    ["Dentist on Tue haircut Fri", ["on Tue", "Fri"], ["Dentist", "haircut"]],
    // Joining words alone are no title.
    ["from friday to monday call mum", ["friday", "monday"], ["call mum", "call mum"]],
    ["until friday and by monday call mum", ["friday", "monday"], ["call mum", "call mum"]],
    ["on friday or monday, log on", ["on friday", "monday"], ["log on", "log on"]],
    ["from monday to friday", ["monday", "friday"], ["", ""]],
    ["in on friday or monday", ["on friday", "monday"], ["", ""]]
  ])("each of two days takes the words beside it: %s", (text, phrases, titles) => {
    const days = phrases.map((p) => ({ from: text.indexOf(p), to: text.indexOf(p) + p.length }));
    expect(days.map((d) => sentenceTitle(text, d.from, d.to, days))).toEqual(titles);
  });

  it("is cut at a word near 60 characters", () => {
    const text = "Write up the long quarterly planning notes for the whole team and send them round on Monday";
    const from = text.indexOf("on Monday");
    const title = sentenceTitle(text, from, from + 9);
    expect(title.length).toBeLessThanOrEqual(60);
    expect(text.startsWith(title)).toBe(true);
    expect(text[title.length]).toBe(" ");
  });
});

describe("same as", () => {
  const review: AiCandidate = { id: "e1", kind: "event", title: "Weekly review", start: "2026-11-09T10:00", end: "2026-11-09T11:00" };
  const far: AiCandidate = { id: "e2", kind: "event", title: "Dentist", start: "2026-12-20T10:00" };
  const shared: AiCandidate = { id: "t1", kind: "task", title: "Send the review notes" };

  it("sends records near a day the paragraph names or sharing its words, at most 20", () => {
    expect(pickCandidates([far, review, shared], ["2026-11-15"], "We talked about the meeting").map((c) => c.id)).toEqual(["e1"]);
    expect(pickCandidates([far, review, shared], [], "the review went well").map((c) => c.id)).toEqual(["e1", "t1"]);
    const many = Array.from({ length: 30 }, (_, i) => ({ ...review, id: `x${i}` }));
    expect(pickCandidates(many, ["2026-11-09"], "")).toHaveLength(20);
  });

  it("guesses on the device only with two shared words on the same day, or every word of the title", () => {
    expect(localSameAs([review], "2026-11-09", "the weekly review went long")?.p).toBe(0.7);
    expect(localSameAs([review], "2026-11-09", "the review last week")).toBeNull();
    expect(localSameAs([review], "2026-11-10", "the review last week")).toBeNull();
    expect(localSameAs([review], null, "our weekly review")?.record.id).toBe("e1");
    expect(localSameAs([review], "2026-11-09", "the meeting")).toBeNull();
  });
});

describe("an event with a day and no time", () => {
  it.each([
    ["09:00", "", "", "09:00"], ["09:00", "21:00", "", "09:00"], ["09:00", "09:00", "09:00", "09:00"],
    ["09:00", "21:00", "09:00", "09:00"], ["09:00", "21:00", "11:30", "11:30"], ["09:00", "09:30", "10:00", "10:00"],
    ["09:00", "10:00", "12:00", "09:00"], ["23:30", "00:00", "07:00", "07:00"]
  ])("with work from %s and no AI from %s until %s starts at %s", (work, from, until, start) => {
    const prefs: Record<string, string> = { work_start: work, ai_off_start: from, ai_off_end: until };
    expect(eventStart({ pref: (name: string) => prefs[name] } as unknown as Store)).toBe(start);
  });
});

describe("updating an accepted record", () => {
  it("proposes the fields that changed in the note, never one changed by hand", () => {
    const written = { title: "Call Ada", due_on: "2026-11-20" };
    expect(updateProposal(written, written, { title: "Call Ada", due_on: "2026-11-21" })).toEqual({ due_on: "2026-11-21" });
    expect(updateProposal(written, { title: "Call Ada", due_on: "2026-11-25" }, { title: "Call Ada", due_on: "2026-11-21" })).toBeNull();
  });
});

describe("AiSuggester", () => {
  afterEach(() => vi.useRealTimers());

  const block = (text: string, from = 0): Block => ({ from, text });
  const answer = (s: Partial<AiSuggestion>): AiSuggestion => ({ paragraph_id: "0", span: [0, 4], kind: "task", fields: { title: "Call" }, blanks: [], confidence: 0.9, label: "Task · Call", ...s });

  function setup(reply: (body: AiSuggestionRequest) => Promise<{ suggestions: AiSuggestion[] }>, candidates?: AiCandidate[]) {
    const request = vi.fn(reply);
    const ai = new AiSuggester({ request, allowed: () => ({ allowSealed: false }), pageId: () => "p1", changed: () => {}, ...(candidates ? { candidates: () => candidates } : {}) });
    return { ai, request };
  }

  it("sends only paragraphs changed since the note opened, once a short pause follows a sentence", async () => {
    vi.useFakeTimers();
    const { ai, request } = setup(async () => ({ suggestions: [answer({})] }));
    const old = block("An old paragraph that is long enough.");
    ai.observe({ blocks: [old, block("", old.text.length + 1)], caret: null, changed: false }, [], false);
    const at = (text: string) => {
      const typed = block(text, old.text.length + 1);
      ai.observe({ blocks: [old, typed], caret: typed.from + typed.text.length, changed: true }, [], false);
      return typed;
    };
    // Typing on into the next sentence sends nothing for the first.
    at("Call Ada tomorrow about the plan.");
    await vi.advanceTimersByTimeAsync(SENTENCE_PAUSE_MS / 2);
    at("Call Ada tomorrow about the plan. Then");
    await vi.advanceTimersByTimeAsync(SENTENCE_PAUSE_MS + 10);
    expect(request).not.toHaveBeenCalled();
    const typed = at("Call Ada tomorrow about the plan. Then email Bob.");
    await vi.advanceTimersByTimeAsync(SENTENCE_PAUSE_MS + 10);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0].paragraphs.map((p) => p.text)).toEqual([typed.text]);
    expect(ai.items([old, typed]).map((i) => i.text)).toEqual(["Call"]);
    // A space after the full stop is the same paragraph.
    at(`${typed.text} `);
    await vi.advanceTimersByTimeAsync(PAUSE_MS + 10);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["`mum` needs a call on friday", "mum needs a call on friday", "mum needs a call"],
    ["please call `mum` on friday", "please call mum on friday", "call mum on"],
    ["on friday please call `mum`", "on friday please call mum", "call mum"]
  ])("reads inline code of the rich editor as its words, and places the answer on them: %s", async (line, sent, quote) => {
    const doc = fromMarkdown(`## Trip to \`oslo\`\n\n${line}`).doc;
    const start = sent.indexOf(quote);
    const { ai, request } = setup(async () => ({ suggestions: [answer({ span: [start, start + quote.length], fields: { title: quote } })] }));
    // The same line with other code of the same length.
    ai.observe({ blocks: richBlocks(fromMarkdown(`## Trip to \`oslo\`\n\n${line.replace("mum", "dad")}`).doc), caret: null, changed: false }, [], false);
    const blocks = richBlocks(doc);
    ai.observe({ blocks, caret: null, changed: true }, [], false);
    await ai.send();
    expect(request.mock.calls.map(([body]) => body.paragraphs.map((p) => [p.context, p.text]))).toEqual([[["Trip to oslo", sent]]]);
    expect(ai.items(blocks).map((i) => [i.text, doc.textBetween(i.from, i.to)])).toEqual([[quote, quote]]);
  });

  it.each([
    ["task", "[ ] call mum friday", "[ ] call mum", "call mum"],
    ["event", "[ ] dentist friday 3pm", "- [ ] dentist", "dentist"],
    ["task", "[ ] call mum friday", "[ ] ", "[ ] "]
  ] as const)("leaves a copied checkbox out of a %s's title, unless it is all of it: %s, titled %j", async (kind, line, title, shown) => {
    const { ai } = setup(async () => ({ suggestions: [answer({ kind, span: [0, line.length], fields: { title } })] }));
    ai.observe({ blocks: [], caret: null, changed: false }, [], false);
    ai.observe({ blocks: [block(line)], caret: null, changed: true }, [], false);
    await ai.send();
    expect(ai.items([block(line)]).map((i) => i.suggestion.fields.title)).toEqual([shown]);
  });

  it("shows a reopened note's answers from the device without asking again, and keeps none where it may not", async () => {
    const request = vi.fn(async (_: AiSuggestionRequest) => ({ suggestions: [answer({})] }));
    const open = (answers: () => AnswerStore | null) => new AiSuggester({ request, allowed: () => ({ allowSealed: false }), pageId: () => "p1", changed: () => {}, answers });
    const typed = block("Call Ada tomorrow about the plan.");
    const first = open(() => answerStore("a1"));
    first.observe({ blocks: [], caret: null, changed: false }, [], false);
    first.observe({ blocks: [typed], caret: typed.text.length, changed: true }, [], false);
    await vi.waitFor(() => expect(first.items([typed]).map((i) => i.text)).toEqual(["Call"]));
    const again = open(() => answerStore("a1"));
    again.observe({ blocks: [typed], caret: null, changed: false }, [], false);
    await vi.waitFor(() => expect(again.items([typed]).map((i) => i.text)).toEqual(["Call"]));
    expect(request).toHaveBeenCalledTimes(1);

    const other = block("Email Bob the slides on Friday.");
    const sealed = open(() => null);
    sealed.observe({ blocks: [], caret: null, changed: false }, [], false);
    sealed.observe({ blocks: [other], caret: other.text.length, changed: true }, [], false);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect((await answerStore("a1").get([...new Set(request.mock.calls[1][0].paragraphs.map((p) => p.hash))])).size).toBe(0);
  });

  it.each([
    ["without a date is asked again on a later day", null, "Renew the parking permit friday.", "2026-12-25", 3],
    ["with a date is answered from the device on a later day", "2026-12-14", "Return the library books friday.", "2026-12-18", 1]
  ])("a line typed again in a note %s", async (_, anchor, text, later, requests) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 14, 23, 50) });
    const request = vi.fn(async (_: AiSuggestionRequest) => ({ suggestions: [answer({ fields: { title: "Call", due_on: request.mock.calls.length === 1 ? "2026-12-18" : "2026-12-25" } })] }));
    const typed = block(text);
    const open = (page: string, blocks: Block[]) => {
      const ai = new AiSuggester({ request, allowed: () => ({ allowSealed: false }), pageId: () => page, changed: () => {}, answers: (note) => answerStore("a1", note), anchor: () => anchor });
      ai.observe({ blocks, caret: null, changed: false }, [], false);
      return ai;
    };
    const days = (ai: AiSuggester) => ai.items([typed]).map((i) => i.suggestion.fields.due_on);
    const type = (ai: AiSuggester) => ai.observe({ blocks: [typed], caret: text.length, changed: true }, [], false);
    const first = open("a", []);
    type(first);
    await vi.waitFor(() => expect(days(first)).toEqual(["2026-12-18"]));

    vi.setSystemTime(new Date(2026, 11, 21, 9));
    const other = open("b", []);
    type(other);
    await vi.waitFor(() => expect(days(other)).toEqual([later]));
    // The line written last week keeps the day it meant then.
    const reopened = open("a", [typed]);
    await vi.waitFor(() => expect(days(reopened)).toEqual(["2026-12-18"]));

    const retyped = open("a", []);
    type(retyped);
    await vi.waitFor(() => expect(days(retyped)).toEqual([later]));
    expect(request).toHaveBeenCalledTimes(requests);
  });

  it("keeps an older answer's tasks, links and mistakes when the rules for new people change", async () => {
    // jsdom has no IndexedDB; this one holds what an earlier build kept.
    const old = { at: Date.now(), checks: [{ paragraph_id: "0" }], items: [
      answer({}),
      answer({ kind: "person", fields: { name: "David Bowie" } }),
      answer({ kind: "person", fields: { name: "Greg" }, same_as: { id: "people/g1", p: 0.9 } })
    ] };
    const rows = new Map<string, unknown>([["a1|h1", old], ["a1|h2", old]]);
    const asRequest = (result?: unknown) => {
      const req: { result?: unknown; onsuccess?: () => void } = { result };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    };
    const objectStore = { get: (k: string) => asRequest(rows.get(k)), put: (row: unknown, k: string) => { rows.set(k, row); }, openCursor: () => asRequest(null) };
    vi.stubGlobal("indexedDB", { open: () => asRequest({ transaction: () => ({ objectStore: () => objectStore }) }) });
    try {
      const store = answerStore("a1");
      const added = answer({ kind: "person", fields: { name: "Priya" } });
      store.put([["h2", { items: [added] }]]);
      await vi.waitFor(() => expect(rows.size).toBe(3));
      const kept = await store.get(["h1", "h2", "h3"]);
      expect([...kept.keys()]).toEqual(["h1", "h2"]);
      expect(kept.get("h1")).toEqual({ items: [old.items[0], old.items[2]], checks: old.checks });
      expect(kept.get("h2")).toEqual({ items: [added] });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("drops new people an earlier build held for Needs you", () => {
    const store = { accountId: "a1", read: () => JSON.stringify({ a1: {} }), changed: () => {} } as unknown as Store;
    const held = (kind: "person" | "task", text: string) => ({ key: `ai|${kind}|${text}`, kind, label: `${kind} · ${text}`, text });
    localStorage.setItem("aquamarine.ask-later.a1", JSON.stringify([held("person", "David Bowie"), held("task", "Call David")].map((a) => ({ ...a, pageId: "n1" }))));
    onTestFinished(() => localStorage.clear());
    expect(askLater(store).map((a) => a.text)).toEqual(["Call David"]);
    keepAskLater(store, "n2", [held("person", "Priya")], false);
    expect(askLater(store).map((a) => a.text)).toEqual(["Call David", "Priya"]);
  });

  it("waits out a pause only while no match is being typed", async () => {
    vi.useFakeTimers();
    const { ai, request } = setup(async () => ({ suggestions: [] }));
    const b = block("Call Ada about the plan");
    ai.observe({ blocks: [block("")], caret: 0, changed: false }, [], false);
    ai.observe({ blocks: [b], caret: b.text.length, changed: true }, [], true);
    vi.advanceTimersByTime(PAUSE_MS + 10);
    expect(request).not.toHaveBeenCalled();
    ai.observe({ blocks: [b], caret: b.text.length, changed: true }, [], false);
    vi.advanceTimersByTime(PAUSE_MS + 10);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("checks a paragraph for mistakes once, after the caret leaves it or the writer pauses", async () => {
    vi.useFakeTimers();
    const request = vi.fn(async (body: AiSuggestionRequest) => ({
      suggestions: [],
      checks: body.checks ? body.paragraphs.filter((p) => p.text.includes("1066")).map((p) => ({ paragraph_id: p.id, span: [p.text.indexOf("1066"), p.text.indexOf("1066") + 4] as [number, number], quote: "1066", message: "The Magna Carta was sealed in 1215.", fix: "1215" })) : []
    }));
    const ai = new AiSuggester({ request, allowed: () => ({ allowSealed: false }), pageId: () => "p1", changed: () => {}, checks: () => true });
    const checked = () => request.mock.calls.filter(([b]) => b.checks).map(([b]) => b.paragraphs.map((p) => p.text));
    const fact = block("The Magna Carta was sealed in 1066 by King John");
    ai.observe({ blocks: [block("")], caret: 0, changed: false }, [], false);
    ai.observe({ blocks: [fact], caret: fact.text.length, changed: true }, [], false);
    await vi.advanceTimersByTimeAsync(PAUSE_MS + 10);
    // Answered for records while still being written, but not checked.
    expect(request).toHaveBeenCalledTimes(1);
    expect(checked()).toEqual([]);
    const next = block("then", fact.text.length + 1);
    ai.observe({ blocks: [fact, next], caret: next.from + next.text.length, changed: true }, [], false);
    await vi.advanceTimersByTimeAsync(10);
    expect(checked()).toEqual([[fact.text]]);
    expect(ai.checks([fact, next]).map((c) => [c.check.quote, c.check.fix])).toEqual([["1066", "1215"]]);
    // A long pause in the next paragraph checks it, and nothing twice.
    await vi.advanceTimersByTimeAsync(CHECK_PAUSE_MS + 10);
    ai.observe({ blocks: [fact, next], caret: 0, changed: false }, [], false);
    await vi.advanceTimersByTimeAsync(CHECK_PAUSE_MS + 10);
    expect(checked()).toEqual([[fact.text]]);
    // Words changed under a mistake: it is not shown on the new words.
    const fixed = block("The Magna Carta was sealed in 1215 by King John");
    expect(ai.checks([fixed])).toEqual([]);
  });

  it.each([
    [403, null],
    [409, null],
    [422, null],
    [429, null],
    [500, "failed"],
    [502, "failed"]
  ])("after %i the status is %s", async (status, shown) => {
    const { ai } = setup(() => Promise.reject(new ApiError(status, "The model timed out")));
    const b = block("Call Ada tomorrow about the plan.");
    ai.observe({ blocks: [], caret: null, changed: false }, [], false);
    ai.observe({ blocks: [b], caret: b.text.length, changed: true }, [], false);
    await vi.waitFor(() => expect(ai.status([b])?.status ?? null).toBe(shown));
    if (shown) expect(ai.status([b])?.detail).toBe("The model timed out");
  });

  it("shows nothing for a rate limit and asks again once it has passed", async () => {
    vi.useFakeTimers();
    let limited = true;
    const request = vi.fn(async () => {
      if (limited) throw new ApiError(429, "Too many requests");
      return { suggestions: [] as AiSuggestion[] };
    });
    const { ai } = setup(request);
    const b = block("Call Ada tomorrow about the plan.");
    ai.observe({ blocks: [], caret: null, changed: false }, [], false);
    ai.observe({ blocks: [b], caret: b.text.length, changed: true }, [], false);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(ai.status([b])).toBeNull();
    limited = false;
    void ai.send();
    await vi.advanceTimersByTimeAsync(10);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    void ai.send();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    vi.useRealTimers();
  });

  it("sends the lines a paragraph sits under and the note's day, and asks again when they change", async () => {
    const request = vi.fn(async (_: AiSuggestionRequest) => ({ suggestions: [] as AiSuggestion[] }));
    let anchor = "2026-11-10";
    const ai = new AiSuggester({ request, allowed: () => ({ allowSealed: false }), pageId: () => "p1", changed: () => {}, anchor: () => anchor });
    const lead = block("next week i need to:");
    const item = (text: string): Block => ({ from: lead.text.length + 1, text, level: 0 });
    ai.observe({ blocks: [lead], caret: null, changed: false }, [], false);
    const rent = item("- pay rent");
    ai.observe({ blocks: [lead, rent], caret: null, changed: true }, [], false);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(request.mock.calls[0][0]).toMatchObject({ anchor_date: "2026-11-10", paragraphs: [{ text: "- pay rent", context: "next week i need to:" }] });
    const other = block("this week i need to:");
    ai.observe({ blocks: [other, rent], caret: null, changed: true }, [], false);
    void ai.send();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(request.mock.calls[1][0].paragraphs).toEqual([expect.objectContaining({ text: "- pay rent", context: "this week i need to:" })]);
    anchor = "2026-11-11";
    ai.observe({ blocks: [other, rent], caret: null, changed: true }, [], false);
    void ai.send();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    ai.dispose();
  });

  it("sends candidates and keeps one answer's groups apart from the next", async () => {
    const candidates: AiCandidate[] = [{ id: "e1", kind: "event", title: "Weekly review", start: "2026-11-09T10:00" }];
    const { ai, request } = setup(async () => ({ suggestions: [answer({ group: "g1" })] }), candidates);
    ai.observe({ blocks: [], caret: null, changed: false }, [], false);
    const one = block("Call about the weekly review.");
    ai.observe({ blocks: [one], caret: one.text.length, changed: true }, [], false);
    await vi.waitFor(() => expect(ai.items([one])).toHaveLength(1));
    const two = block("Call them again about the review.");
    ai.observe({ blocks: [one, two], caret: one.text.length + two.text.length, changed: true }, [], false);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(request.mock.calls[0][0].candidates).toEqual(candidates);
    const both = await vi.waitFor(() => {
      const items = ai.items([one, { ...two, from: one.text.length + 1 }]);
      expect(items).toHaveLength(2);
      return items;
    });
    expect(both[0].suggestion.group).not.toBe(both[1].suggestion.group);
  });
});
