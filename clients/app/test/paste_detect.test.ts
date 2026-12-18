import { beforeAll, describe, expect, it } from "vitest";
import { readingsOf, type ReadContext } from "../src/quick_parse";
import { wasmReady } from "../src/wasm";
import { dateOrder } from "../src/date_phrases";
import { EVENT_LINES, MAX_CHARS, MAX_LINES, MAX_TASKS, pasteOffers, webAddress, type PasteOffer } from "../src/editor/paste_detect";

// Days and times are read by the core's parser (WebAssembly, loaded in
// test/setup.ts), as the app reads them; 2026-12-19 is a Saturday.
const TODAY = "2026-12-19";
const cx = (order = "ymd"): ReadContext => ({ today: TODAY, order: dateOrder(order), projects: [] });
const offers = (text: string, order?: string) => pasteOffers(text, (line) => readingsOf(line, cx(order)), TODAY);
const kinds = (text: string, order?: string) => offers(text, order).map((o) => o.kind);
const tasks = (text: string) => (offers(text).find((o) => o.kind === "tasks") as Extract<PasteOffer, { kind: "tasks" }> | undefined)?.items.map((i) => i.text);
const event = (text: string, order?: string) => offers(text, order).find((o) => o.kind === "event") as Extract<PasteOffer, { kind: "event" }> | undefined;

beforeAll(async () => { await wasmReady; });

describe("list lines become a tasks offer", () => {
  it.each([
    ["hyphens", "- milk\n- eggs\n- bread"],
    ["asterisks", "* milk\n* eggs\n* bread"],
    ["pluses", "+ milk\n+ eggs\n+ bread"],
    ["round bullets from a web page", "• milk\n• eggs\n• bread"],
    ["Word's middle dots", "· milk\n· eggs\n· bread"],
    ["en dashes", "– milk\n– eggs\n– bread"],
    ["numbers with dots", "1. milk\n2. eggs\n3. bread"],
    ["numbers with brackets", "1) milk\n2) eggs\n3) bread"],
    ["numbers in brackets", "(1) milk\n(2) eggs\n(3) bread"],
    ["letters", "a) milk\nb) eggs\nc) bread"],
    ["Markdown boxes", "- [ ] milk\n- [ ] eggs\n- [ ] bread"],
    ["bare boxes", "[ ] milk\n[] eggs\n[ ] bread"],
    ["ballot boxes", "☐ milk\n☐ eggs\n☐ bread"],
    ["indented items", "  - milk\n    - eggs\n  - bread"],
    ["Windows line ends", "- milk\r\n- eggs\r\n- bread"],
    ["blank lines between", "- milk\n\n- eggs\n\n- bread"],
    ["short unmarked lines", "milk\neggs\nbread"],
    ["a lead-in line", "Groceries:\nmilk\neggs\nbread"]
  ])("%s", (_name, text) => {
    expect(tasks(text)).toEqual(["milk", "eggs", "bread"]);
  });

  it("leaves out ticked items, keeping the open ones", () => {
    expect(tasks("- [x] milk\n- [ ] eggs\n- [X] butter\n- [ ] bread")).toEqual(["eggs", "bread"]);
  });

  it("takes only the list out of prose around it", () => {
    expect(tasks("Hi all, notes from today's call.\n\n- send the deck to Priya\n- book the venue\n\nThanks, Sam.")).toEqual(["send the deck to Priya", "book the venue"]);
  });

  it("offers one box on its own", () => {
    expect(tasks("- [ ] renew passport")).toEqual(["renew passport"]);
  });

  it("reads each line's day with the parser", () => {
    const o = offers("- call the dentist tomorrow\n- pay rent fri") [0] as Extract<PasteOffer, { kind: "tasks" }>;
    expect(o.items.map((i) => i.task.due_on)).toEqual(["2026-12-20", "2026-12-25"]);
  });

  it.each([
    ["one bullet", "- milk"],
    ["prose sentences", "We met on the stairs.\nIt was raining, so we went inside."],
    ["long unmarked lines", "this line goes on for a good while about the meeting and the plan\nand this one also keeps going for longer than a list item would"],
    ["a heading and a paragraph", "# Notes\nsome thoughts on the trip"],
    ["a quote", "> one\n> two"],
    ["ticked items only", "- [x] milk\n- [x] eggs"]
  ])("not for %s", (_name, text) => {
    expect(tasks(text)).toBeUndefined();
  });
});

describe("a web address becomes a card offer", () => {
  it.each([
    ["https://example.com/post/1", "https://example.com/post/1"],
    ["  https://example.com  ", "https://example.com"],
    ["example.com/post?id=2", "https://example.com/post?id=2"],
    ["www.example.org", "https://www.example.org"],
    ["news.ycombinator.com", "https://news.ycombinator.com"],
    ["sub.example.co.uk/a#b", "https://sub.example.co.uk/a#b"],
    ["<https://example.com/a>", "https://example.com/a"],
    ["[https://example.com/a](https://example.com/a)", "https://example.com/a"],
    ["https://example.com/a.", "https://example.com/a"],
    ["https://en.wikipedia.org/wiki/Hollow_(album))", "https://en.wikipedia.org/wiki/Hollow_(album)"],
    ["- https://example.com/a", "https://example.com/a"]
  ])("%s", (text, url) => {
    const card = offers(text).find((o) => o.kind === "card") as Extract<PasteOffer, { kind: "card" }> | undefined;
    expect(card?.url).toBe(url);
  });

  it.each([
    ["http://example.com", "the server reads https only"],
    ["ftp://example.com/file", "another scheme"],
    ["mailto:sam@example.com", "an email link"],
    ["notes.md", "a file name"],
    ["report.final.pdf", "a file name with dots"],
    ["e.g.", "an abbreviation"],
    ["v1.2", "a version"],
    ["see https://example.com for more", "an address inside a sentence"],
    ["https://a.com\nhttps://b.com", "two addresses"],
    ["localhost:3000", "no dot"]
  ])("not for %s (%s)", (text) => {
    expect(kinds(text)).not.toContain("card");
  });

  it("is not read as a task line", () => {
    expect(webAddress("example.com/a")).toBe("https://example.com/a");
    expect(kinds("- example.com/a\n- milk\n- eggs")).toEqual(["tasks", "card"]);
    expect(tasks("- example.com/a\n- milk\n- eggs")).toEqual(["milk", "eggs"]);
  });
});

describe("a line naming a day to come becomes an event offer", () => {
  it.each([
    ["lunch with sam friday 12:30", "2026-12-25", "12:30"],
    ["Dentist appointment on Monday at 3pm", "2026-12-21", "15:00"],
    ["standup tomorrow 9-9:15am", "2026-12-20", "09:00"],
    ["team dinner 23 dec 7pm", "2026-12-23", "19:00"],
    ["Team Dinner Dec 23 at 7:00 PM", "2026-12-23", "19:00"],
    ["dinner with mum tomorow 6pm", "2026-12-20", "18:00"],
    ["standup tmrw 9am", "2026-12-20", "09:00"],
    ["review meeting with Priya thurs 14:00", "2026-12-24", "14:00"],
    ["party on the 23rd of december at 8pm", "2026-12-23", "20:00"],
    ["launch call 2026-12-23 19:30", "2026-12-23", "19:30"],
    ["coffee with Ana sun at 07:15", "2026-12-20", "07:15"]
  ])("%s", (text, date, time) => {
    const e = event(text);
    expect(e?.event.date).toBe(date);
    expect(e?.event.time).toBe(time);
  });

  it("reads numeric dates in the workspace's order", () => {
    expect(event("party 03/01/2027 8pm", "dmy")?.event.date).toBe("2027-01-03");
    expect(event("party 03/01/2027 8pm", "mdy")?.event.date).toBe("2027-03-01");
  });

  it("finds the line in a pasted message", () => {
    const e = event("Hi Ana,\nThanks for the chat.\nDinner at Luigi's friday 7pm?\nSam");
    expect(e?.line).toBe("Dinner at Luigi's friday 7pm?");
  });

  it.each([
    ["a day gone by", "lunch with sam 3 dec 2026 12:30"],
    ["no day", "slept badly, coffee helped"],
    ["a long paragraph", `${"word ".repeat(50)}friday 3pm`]
  ])("not for %s", (_name, text) => {
    expect(event(text)).toBeUndefined();
  });

  it("leaves a dated list item to its task", () => {
    expect(kinds("- pay rent fri 9am\n- milk")).toEqual(["tasks"]);
  });
});

describe("mixed pastes", () => {
  it("offers each kind once", () => {
    const text = "Trip prep:\n- book flights\n- pack charger\nFlight leaves monday 6am\nhttps://airline.example.com/booking/123";
    expect(kinds(text)).toEqual(["tasks", "event", "card"]);
  });

  it("offers nothing for plain prose", () => {
    expect(offers("I went for a walk and it was quiet. The river was high after the rain.")).toEqual([]);
  });
});

describe("huge pastes", () => {
  it("reads nothing past the character limit", () => {
    let calls = 0;
    expect(pasteOffers("- milk\n".repeat(MAX_CHARS / 7 + 1), () => { calls++; return []; }, TODAY)).toEqual([]);
    expect(calls).toBe(0);
  });

  it("reads nothing past the line limit", () => {
    let calls = 0;
    expect(pasteOffers("a\n".repeat(MAX_LINES + 1), () => { calls++; return []; }, TODAY)).toEqual([]);
    expect(calls).toBe(0);
  });

  it("offers no tasks for a list too long to be a to-do list", () => {
    expect(tasks(Array.from({ length: MAX_TASKS + 1 }, (_v, i) => `- item ${i}`).join("\n"))).toBeUndefined();
  });

  it("asks the parser about a bounded number of lines", () => {
    let calls = 0;
    const prose = Array.from({ length: MAX_LINES }, (_v, i) => `line ${i} of a long letter that keeps going.`).join("\n");
    pasteOffers(prose, () => { calls++; return []; }, TODAY);
    expect(calls).toBe(EVENT_LINES);
  });
});
