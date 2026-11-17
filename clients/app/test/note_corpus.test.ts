import { describe, expect, it } from "vitest";
import corpus from "./fixtures/note-corpus.json";
import type { Known } from "../src/suggestions";
import { devicePlan, type DevicePlan } from "./device_plan";

// Realistic notes (typed, dictated, quick capture, formatted, meetings,
// journals, study, code, recipes, pastes) and what each line should give.
// Some cases need the AI; the device misses are listed in KNOWN_MISSES,
// so a regression and a newly passing case both fail this test.

interface Expect { line: string; kind: string; title?: string; due?: string | null; start?: string; people?: string[] }
interface Note { id: string; source: string; title: string | null; body: string; expect: Expect[] }

const known: Known = {
  notes: [],
  records: [
    ...corpus.people.map((p, i) => ({ extensionId: "people", recordId: `p${i}`, name: p.name, aliases: p.aliases, prefix: "@", collection: "People", person: true })),
    { extensionId: "books", recordId: "b0", name: "The Great Gatsby", prefix: "", collection: "Books", person: false },
    { extensionId: "recipes", recordId: "r0", name: "Banana bread", prefix: "", collection: "Recipes", person: false }
  ],
  tags: []
};

const STOP = new Set(["the", "and", "with", "for", "about", "from", "that", "this", "your", "our"]);
const words = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= 3 && !STOP.has(w));

// The device's title says what the expected one does: half its words, by
// their first four letters.
function gist(expected: string, title: string) {
  const want = words(expected);
  const have = words(title).map((w) => w.slice(0, 4));
  return !want.length || want.filter((w) => have.includes(w.slice(0, 4))).length * 2 >= want.length;
}

type Result = "pass" | "miss" | "shown" | "auto";

function score(plan: DevicePlan, e: Expect): Result {
  const offers = plan.offers.filter((o) => o.line.includes(e.line) || (!!o.line.trim() && e.line.includes(o.line.trim())));
  if (e.kind === "none") return offers.some((o) => o.decision === "auto") ? "auto" : offers.length ? "shown" : "pass";
  if (e.kind === "person-link" || e.kind === "entry-link") {
    const names = plan.entries.filter((x) => x.line.includes(e.line)).flatMap((x) => x.names);
    const want = e.people ?? [e.title!];
    return want.every((n) => names.includes(n)) ? "pass" : "miss";
  }
  const ok = offers.some((o) => {
    if (o.kind !== e.kind || !gist(e.title ?? "", o.title)) return false;
    return e.kind === "task" ? (o.when?.slice(0, 10) ?? null) === (e.due ?? null) : o.when === e.start;
  });
  return ok ? "pass" : "miss";
}

const id = (n: Note, e: Expect) => `${n.id}: ${e.line} (${e.kind})`;

// Device misses, each for want of something only the AI reads well.
const KNOWN_MISSES: string[] = [
  "formatted-weekly-headings: Send invoice to Bob (task)",
  "formatted-weekly-headings: Dentist 2:30pm (event)",
  "formatted-weekly-headings: bring insurance card (task)",
  "formatted-weekly-headings: book follow-up with Dr. Patel (task)",
  "formatted-weekly-headings: Dinner with Alice 7pm (event)",
  "formatted-daily-2026-11-18: email Sam the slides (task)",
  "formatted-daily-2026-11-18: gym after work (task)",
  "formatted-daily-2026-11-18: pick up parcel before 6 (task)",
  "formatted-schedule-table: | Wed | Piano lesson 5pm | (event)",
  "formatted-schedule-table: | Sat | Gary's birthday party 8pm | (event)",
  "formatted-next-week-leadin: Tue: call Dr. Patel's office (task)",
  "typed-messy-1: tmrw call alcie abt the lease (task)",
  "typed-messy-1: fridy dentist appt 4pm (event)",
  "typed-messy-1: need milk (task)",
  "typed-messy-1: f/u w/ jeny re: invoice asap (task)",
  "typed-messy-1: wensday mtg w/ garry 11 (event)",
  "typed-messy-2-emoji: gym mon + wed (event)",
  "typed-messy-2-emoji: call mum (task)",
  "typed-messy-2-emoji: eow deadline for grant app (task)",
  "voice-errands-1: call the landlord on friday at too (event)",
  "voice-errands-1: pick up the dry cleaning like tomorrow (task)",
  "voice-errands-1: buy a birthday present for jennie before the weekend (task)",
  "voice-errands-1: jennie (person-link)",
  "voice-self-correction: the dentist is on thursday no wait wednesday at for pm (event)",
  "voice-self-correction: to morrow email garry about the budget (task)",
  "voice-spelled-numbers: the meeting with sam is at three thirty on the fourth of december (event)",
  "voice-spelled-numbers: finish the slides before that (task)",
  "voice-spelled-numbers: call bob back (task)",
  "voice-spelled-numbers: book a table for six at seven (task)",
  "voice-lunch-library: jenny and I are having lunch next tuesday at noon (event)",
  "voice-lunch-library: return the library book by like the twentieth (task)",
  "voice-lunch-library: maybe get a haircut sometime (none)",
  "voice-reschedule-patel: he wants to move our one on one to friday at ten (event)",
  "voice-reschedule-patel: Garry (person-link)",
  "voice-reschedule-patel: pay the electricity bill (task)",
  "voice-reschedule-patel: submit the form by the end of the day (task)",
  "voice-reschedule-patel: Dr Patel's appointment is Monday the thirtieth at nine am (event)",
  "voice-several-in-one-breath: dinner at Alice's at seven thirty (event)",
  "voice-several-in-one-breath: get Bob a thank you card (task)",
  "mobile-milk: milk eggs bread (task)",
  "mobile-rent: rent!! (task)",
  "mobile-mum-bday: mum bday sun (event)",
  "mobile-mum-bday: flowers (task)",
  "meeting-standup-changes: moved standup to 11 (from 9:30) starting tmrw (event)",
  "meeting-board-prep: bring printouts (task)",
  "meeting-board-prep: Action: me - email board by eod thurs (task)",
  "journal-rough-weekend: I promised Alice I'd help her move on Saturday the 28th (event)",
  "journal-rough-weekend: Mum's coming to visit december 12 for a week (event)",
  "journal-grant-garage: She thinks I should apply for the grant. Deadline is december 11 apparently. (task)",
  "journal-mums-birthday: Mum's birthday is next sunday (event)",
  "journal-mums-birthday: need to sort a present (task)",
  "study-bio-lecture: Review chapter 7 before exam (task)",
  "study-bio-lecture: Exam is dec 3 at 9am, room B12 (event)",
  "study-bio-lecture: lab report due next friday (task)",
  "tech-bug-list: dates parse wrong in UTC+13 - investigate (task)",
  "tech-bug-list: Release v2.1 on dec 8 at 10am PST (event)",
  "recipe-banana-bread: buy bananas tmrw!! (task)",
  "recipe-banana-bread: making banana bread saturday for Sam (task)",
  "mixed-recurring: every monday gym 7am (event)",
  "mixed-recurring: pay rent on the 1st of every month (task)",
  "mixed-trip-range: hotel check in dec 3 (none)",
  "mixed-relative-dates: drop off keys next friday (task)",
  "mixed-time-zones: dinner at 8 tonight w/ bob (event)",
  "mixed-cancellations: friday lunch with bob still on - 12:30 (event)",
  "mixed-meet-ambiguity: coffee with jenny sometime next week (task)",
  "paste-all-hands-email: the all-hands is on Thursday Nov 19 at 2pm in the main hall (event)",
  "paste-article: Don't forget to subscribe by friday for 20% off! (none)",
  "paste-calendar-invite: When: Tue Nov 24, 2026 10:00am - 11:30am (PST) (event)",
  "typed-messy-4-al-potluck: Al (person-link)",
  "typed-messy-4-al-potluck: bring banana bread (task)",
  "typed-venting-offsite: offsite is dec 9-10 (event)",
  "typed-venting-offsite: cant believe it's already nov 16 (none)",
  "formatted-daily-2026-11-20: send Alice the draft (task)",
  "formatted-bold-dates: **Sat** Sam's housewarming (event)"
];

describe("the note corpus on the device", () => {
  const notes = corpus.notes as Note[];
  const results = notes.flatMap((n) => {
    const plan = devicePlan(known, corpus.today, n.title ?? "", n.body);
    return n.expect.map((e) => ({ note: n, e, result: score(plan, e), plan }));
  });

  it("applies nothing on its own from a line that should give nothing", () => {
    expect(results.filter((r) => r.result === "auto").map((r) => id(r.note, r.e))).toEqual([]);
  });

  it("misses only the known cases", () => {
    const failing = results.filter((r) => r.result !== "pass").map((r) => id(r.note, r.e));
    if (process.env.CORPUS_REPORT) report(results);
    expect({ newly: failing.filter((f) => !KNOWN_MISSES.includes(f)), passing: KNOWN_MISSES.filter((f) => !failing.includes(f)) }).toEqual({ newly: [], passing: [] });
  });
});

function report(results: { note: Note; e: Expect; result: Result; plan: DevicePlan }[]) {
  const by = (key: (r: (typeof results)[number]) => string) => {
    const out: Record<string, string> = {};
    for (const r of results) {
      const k = key(r);
      const [p, t] = (out[k] ?? "0/0").split("/").map(Number);
      out[k] = `${p + (r.result === "pass" ? 1 : 0)}/${t + 1}`;
    }
    return out;
  };
  console.log(JSON.stringify({
    overall: by(() => "all").all,
    source: by((r) => r.note.source),
    kind: by((r) => r.e.kind),
    kinds: Object.fromEntries(results.map((r) => [r.note.id, r.plan.kind]).filter(([, k]) => k)),
    none: { shown: results.filter((r) => r.result === "shown").length, auto: results.filter((r) => r.result === "auto").length },
    failing: results.filter((r) => r.result !== "pass").map((r) => {
      const got = r.plan.offers.filter((o) => o.line.includes(r.e.line)).map((o) => `${o.kind}/${o.decision} "${o.title}" ${o.when}`);
      const want = r.e.kind === "task" ? `"${r.e.title}" ${r.e.due}` : r.e.kind === "event" ? `"${r.e.title}" ${r.e.start}` : "";
      return `${r.result} ${id(r.note, r.e)} want ${want} got ${got.join("; ") || "-"}`;
    })
  }, null, 1));
}
