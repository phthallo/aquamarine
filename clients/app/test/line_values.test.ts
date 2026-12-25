import { describe, it, expect, vi, onTestFinished } from "vitest";
import { calculate, deviceLocale, editableNumber, typedValue, type CalcOptions, type Rates } from "../src/line_values/calc";
import { placeValues } from "../src/editor/line_values";
import { fromMarkdown } from "../src/editor/markdown_doc";
import { richBlocks } from "../src/editor/suggest_rich";
import { sourceBlocks } from "../src/suggestions";
import { readValuesSpec, valueLines, ValueSuggester, writeValuesSpec } from "../src/line_values/ai_values";
import { properties, setProperties } from "../src/markdown";

// Tuesday 3 Nov 2026, as in date_phrases.test.ts.
const TUESDAY = "2026-11-03";
const RATES: Rates = { date: "2026-11-02", rates: { EUR: 1, USD: 1.1, AUD: 1.65, GBP: 0.85 } };
const EN = deviceLocale("en-US");
const DE = deviceLocale("de-DE");
const AU = deviceLocale("en-AU");
const opts = (extra: Partial<CalcOptions> = {}): CalcOptions => ({ today: TUESDAY, rates: RATES, locale: EN, ...extra });
const shown = (line: string, extra?: Partial<CalcOptions>) => {
  const c = calculate(line, opts(extra));
  return c && c.value.shown ? c.value.text : null;
};

describe("calculator lines", () => {
  // Each row is one way people write a sum; the answer is what shows.
  it.each([
    ["25*18+120", "570"],
    ["25 * 18 + 120", "570"],
    ["25 x 18 + 120", "570"],
    ["25×18+120", "570"],
    ["(2 + 3) * 4", "20"],
    ["2^10", "1,024"],
    ["-2^2", "-4"],
    ["10 / 4", "2.5"],
    ["10-4", "6"],
    ["7 ÷ 2", "3.5"],
    ["1/3", "0.333333"],
    ["250 + 15%", "287.5"],
    ["250 + 15 %", "287.5"],
    ["250 - 10%", "225"],
    ["15% of 200", "30"],
    ["200 * 15%", "30"],
    ["1,250 + 1,000", "2,250"],
    ["2,5 * 2", "5"],
    ["0.5 + .25", "0.75"],
    ["5k / 4", "1,250"],
    ["- 25*4", "100"],
    ["* 12 * 3", "36"],
    ["1. 6*7", "42"],
    ["- [ ] 6*7", "42"],
    ["> 6*7", "42"],
    ["100000000 * 100000000", "1e+16"],
    ["123456789 * 987654321", "1.219326e+17"]
  ])("%s gives %s", (line, answer) => {
    expect(shown(line)).toBe(answer);
  });

  it.each([
    ["5 km in mi", "3.11 mi"],
    ["5km to miles", "3.11 mi"],
    ["5 KM as mi", "3.11 mi"],
    ["3 cups in ml", "709.76 ml"],
    ["70 kg in lb", "154.32 lb"],
    ["20 C in F", "68 °F"],
    ["20°C to °F", "68 °F"],
    ["98.6 F in C", "37 °C"],
    ["12 in in cm", "30.48 cm"],
    ["2 h + 30 min", "2.5 h"],
    ["90 min in h", "1.5 h"],
    ["8 oz in g", "226.8 g"],
    ["8 oz in ml", "236.59 ml"],
    ["8 fl oz in ml", "236.59 ml"],
    ["1 lb + 4 oz", "1.25 lb"],
    ["5km-3km", "2 km"],
    ["5 km - 3 km", "2 km"],
    ["€10 - €4", "€6.00"],
    ["€100-10%", "€90.00"],
    ["50-10%", "45"],
    ["20 C + 5 C", "25 °C"],
    ["500 kj in kcal", "119.5 kcal"]
  ])("%s gives %s", (line, answer) => {
    expect(shown(line)).toBe(answer);
  });

  it.each([
    ["120 EUR in AUD", "A$198.00"],
    ["120 eur to aud", "A$198.00"],
    ["€120 in USD", "$132.00"],
    ["$10 + $5", "$15.00"],
    ["£17 + 3 EUR", "£19.55"],
    ["100 USD / 4", "$25.00"]
  ])("%s gives %s", (line, answer) => {
    expect(shown(line)).toBe(answer);
  });

  it("reads separators and $ the way the device writes them", () => {
    expect(shown("1.250 + 1.000", { locale: DE })).toBe("2.250");
    expect(shown("2,5 * 2", { locale: DE })).toBe("5");
    expect(shown("3 cups in ml", { locale: AU })).toBe("750 ml");
    expect(shown("$10 in EUR", { locale: AU })).toMatch(/^EUR\s6\.06$/);
  });

  it.each([
    ["today + 10 days", "Fri 13 Nov"],
    ["today+10d", "Fri 13 Nov"],
    ["fri + 3 weeks", "Fri 27 Nov"],
    ["tomorrow - 2 days", "Mon 2 Nov"],
    ["today + 60 days", "Sat 2 Jan 2027"],
    ["today + 1 month", "Thu 3 Dec"],
    ["today+1mo", "Thu 3 Dec"],
    ["jan 31 + 1 month", "Sun 28 Feb 2027"],
    ["jan 31 - 1 month", "Thu 31 Dec"],
    ["today + 2 years", "Fri 3 Nov 2028"],
    ["Today + 1 Yr", "Wed 3 Nov 2027"],
    ["dec 25 - today", "52 days"],
    ["days until dec 25", "52 days"],
    ["Days until 25th December", "52 days"],
    ["until tomorrow", "1 day"],
    ["till fri", "3 days"],
    ["days until today", "0 days"],
    ["weeks until dec 1", "4 weeks"],
    ["weeks until nov 12", "1 week 2 days"],
    ["days since nov 1", "2 days"],
    ["days since dec 25", "313 days"],
    ["since oct 3", "31 days"],
    ["days since fri", "4 days"],
    ["days since tuesday", "0 days"]
  ])("%s gives %s", (line, answer) => {
    expect(shown(line)).toBe(answer);
  });

  // On Tuesday 3 November 2026: Sydney is UTC+11, London UTC+0.
  it.each([
    ["3pm sydney in london", "4:00 AM"],
    ["9am London to Sydney", "8:00 PM"],
    ["11pm london in tokyo", "8:00 AM Wed"],
    ["9:30am new york to los angeles", "6:30 AM"],
    ["15:00 utc in perth", "11:00 PM"],
    ["8 am san francisco in delhi", "9:30 PM"],
    ["12am sydney in london", "1:00 PM Mon"]
  ])("%s gives %s", (line, answer) => {
    expect(shown(line)?.replace(/\s/g, " ")).toBe(answer);
  });

  // Lines that are not one calculation: nothing shows.
  it.each([
    ["a bare number", "42"],
    ["a sentence with a number", "buy 3 apples"],
    ["a sentence with a sum in it", "we spent 25 + 18 on lunch"],
    ["an ISO date", "2026-12-11"],
    ["a numeric date", "11/20"],
    ["a time range", "2-4pm"],
    ["a time range without pm", "9-10:30"],
    ["a day and time", "fri 3pm"],
    ["a day alone", "next friday"],
    ["a phone number", "0412 345 678"],
    ["a phone number with a dash", "555-1234"],
    ["a range of years", "1990-2000"],
    ["a version", "1.2.3"],
    ["an unknown unit", "5 parsecs in mi"],
    ["units of two kinds", "5 km in kg"],
    ["a plain number to a unit", "5 in cm"],
    ["an ounce with nothing to say which", "8 oz * 2"],
    ["division by zero", "5 / 0"],
    ["a currency without a rate", "5 XYZ in EUR"],
    ["inline code", "`2 + 2`"],
    ["a link", "[2+2](https://example.com)"],
    ["a wikilink", "[[2+2]]"],
    ["a table row", "| 2 + 2 | 4 |"],
    ["a heading", "## 2 + 2"],
    ["a masked span", "2 + ￼"],
    ["two lines of a paragraph", "100\n-20"],
    ["a sum already answered", "2 + 2 = 4"],
    ["a date past year 9999", "today + 9999 years"],
    ["a date before year 1000", "today - 2100 years"],
    ["a countdown to a day gone", "days until 2026-11-01"],
    ["a count since a day to come", "days since 2026-12-25"],
    ["a countdown to no day", "until further notice"],
    ["a time without am, pm or minutes", "3 sydney in london"],
    ["a place with no time zone", "3pm narnia in london"],
    ["an hour past 12 with pm", "13pm sydney in london"],
    ["a count since a word for a day to come", "days since tomorrow"],
    ["a count since next week", "since next week"],
    ["a count since a past word", "since yesterday"],
    ["a sentence with until", "wait until friday to call"],
    ["a countdown to a time", "until fri 3pm"],
    ["a range of cups", "2-3 cups"],
    ["a range in a list", "- 2-3 tbsp"],
    ["a range of minutes", "5-10 min"],
    ["a range with an en dash", "20–25 min"],
    ["a range of decimals", "1.5-2 kg"],
    ["a range of prices", "€5-10"],
    ["a range of prices on both ends", "€5-€10"],
    ["a range of a currency code", "10-20 EUR"],
    ["temperatures on two scales added", "20 C + 5 F"],
    ["temperatures on two scales taken away", "68 F - 20 C"],
    ["temperatures in kelvin and celsius", "300 kelvin - 20 C"]
  ])("%s: %s", (_name, line) => {
    expect(shown(line)).toBeNull();
  });

  it("works out currencies only with rates", () => {
    expect(shown("120 EUR in AUD", { rates: null })).toBeNull();
    expect(shown("$10 + $5", { rates: null })).toBe("$15.00");
  });

  it.each([
    ["25*18 =", "450"],
    ["5 km in mi=", "3.11 mi"],
    ["Total: 4 + 6 + 5 =", "15"],
    ["Budget: 120 * 3 =", "360"],
    ["Total 4 + 6 + 5 =", "15"],
    ["rent: $1,200 * 12 =", "$14,400.00"],
    ["Grand total: (2 + 3) * 4 =", "20"],
    ["$4.50 =", null],
    ["Total: $4.50 =", null],
    ["today - 3 days =", "Sat 31 Oct"]
  ])("offers the answer after a trailing =, after a label too, and only for a sum: %s", (line, answer) => {
    const found = calculate(line, opts());
    if (answer == null) expect(found).toBeNull();
    else expect(found).toMatchObject({ ghost: true, value: { text: answer } });
  });

  it("works out a line without a trailing = only when the whole line is a sum", () => {
    expect(calculate("25*18", opts())).toMatchObject({ ghost: false });
    expect(calculate("Total: 4 + 6 + 5", opts())).toBeNull();
  });

  it("keeps an amount on its own for totals without showing an answer", () => {
    expect(calculate("- $4.50", opts())?.value).toMatchObject({ number: 4.5, unit: "USD", shown: false });
    expect(calculate("2 h", opts())?.value).toMatchObject({ number: 2, unit: "h", shown: false });
    expect(calculate("350 kcal", opts())?.value).toMatchObject({ number: 350, unit: "kcal", shown: false });
  });
});

// The totals of a note as the editors place them: each section's header
// line with its total, and the note's row.
function totals(doc: string) {
  const frame = placeValues(sourceBlocks(doc), null, { on: () => true, options: () => opts(), wantRates: () => {} }, null);
  const line = (at: number) => doc.slice(doc.lastIndexOf("\n", at - 1) + 1, at).trim();
  return { sections: frame.totals.map((t) => [line(t.at), t.text]), note: frame.note?.text ?? null };
}

describe("totals", () => {
  it.each([
    ["plus and minus amounts under a label", "Expenses:\n- $12.50\n- -$2.50\n- 3 * $4\n", [["Expenses:", "$22.00"]], null],
    ["units kept apart", "## Monday\n- 2 h\n- 1.5 h\n- 350 kcal\n- 675 kcal\n", [["## Monday", "3.5 h · 1,025 kcal"]], null],
    ["a blank line ends a label's section", "Food:\n- $5\n- $7\n\n- $100\n", [["Food:", "$12.00"]], "$112.00"],
    ["a nested bullet ending in : starts its own section", "- Trip:\n  - $200\n  - $50\n- $10\n", [["- Trip:", "$250.00"]], "$260.00"],
    ["labels under a heading", "# Budget\nRent:\n- $1000\n- $50\nOther:\n- $5\n- $5\n", [["Rent:", "$1,050.00"], ["Other:", "$10.00"]], "$1,060.00"],
    ["one value says nothing a total would", "Lunch:\n- $12\n\nDinner:\n- $20\n- $5\n", [["Dinner:", "$25.00"]], "$37.00"],
    ["days are not added up", "Dates:\n- today + 1 day\n- today + 2 days\n", [], null],
    ["sentences with amounts are not values", "Shopping:\n- milk $2\n- bread $4\n", [], null],
    ["euros and dollars kept apart", "Trip:\n- €20\n- €5\n- $10\n- $3\n", [["Trip:", "€25.00 · $13.00"]], null],
    ["plain numbers total in their section only", "6*7\n\nScores:\n- 3+4\n- 2*5\n\n2 h\n", [["Scores:", "17"]], null],
    ["a sum answered with Tab still counts", "Scores:\n- 3+4 = 7\n- 2*5\n", [["Scores:", "17"]], null],
    ["an answered conversion counts in its unit", "Run:\n- 5 km in mi = 3.11 mi\n- 2 mi\n", [["Run:", "5.11 mi"]], null],
    ["values in two sections give the note's row", "Mon:\n- 2 h\n- 1 h\n\nTue:\n- 3 h\n- 30 min\n", [["Mon:", "3 h"], ["Tue:", "3 h · 30 min"]], "6 h · 30 min"]
  ])("%s", (_name, doc, sections, note) => {
    expect(totals(doc)).toEqual({ sections, note });
  });
});

// The ticked counts a note shows, by the line they end, with sums off.
function counts(doc: string) {
  const frame = placeValues(sourceBlocks(doc), null, { on: () => false, options: () => opts(), wantRates: () => {} }, null);
  const line = (at: number) => doc.slice(doc.lastIndexOf("\n", at - 1) + 1, at).trim();
  return frame.counts.map((c) => [line(c.at), c.text]);
}

describe("checklist counts", () => {
  it.each([
    ["under a heading", "## Packing\n- [x] passport\n- [ ] hat\n- [ ] coat\n", [["## Packing", "1/3"]]],
    ["under a : line", "Groceries:\n- [ ] milk\n- [X] eggs\n", [["Groceries:", "1/2"]]],
    ["all ticked", "Done:\n- [x] a\n- [x] b\n", [["Done:", "2/2"]]],
    ["one item says nothing a count would", "Errands:\n- [ ] post\n", []],
    ["a checklist with nothing above it", "- [ ] a\n- [x] b\n", []],
    ["plain bullets and struck lines are not items", "Notes:\n- one\n- ~~two~~\n- [ ] three\n", []],
    ["a blank line ends a : line's section", "Today:\n- [ ] a\n\n- [ ] b\n- [x] c\n", []],
    ["each sub-heading counts its own", "# Trip\n## Before\n- [x] book\n- [ ] pack\n## After\n- [ ] unpack\n- [ ] wash\n", [["## Before", "1/2"], ["## After", "0/2"]]],
    ["a nested : item counts the items under it", "- [ ] Pack:\n  - [x] socks\n  - [ ] hat\n", [["- [ ] Pack:", "1/2"]]]
  ])("%s", (_name, doc, shownCounts) => {
    expect(counts(doc)).toEqual(shownCounts);
  });
});

// The answers a note shows, by line, as the editors place them.
function answers(doc: string) {
  const frame = placeValues(sourceBlocks(doc), null, { on: () => true, options: () => opts(), wantRates: () => {} }, null);
  const line = (at: number) => doc.slice(doc.lastIndexOf("\n", at - 1) + 1, at).trim();
  return frame.values.filter((v) => v.label).map((v) => [line(v.at), v.label]);
}

describe("named values", () => {
  it.each([
    ["a name used below", "rent = $1,200\nrent * 12\n", [["rent * 12", "= $14,400.00"]]],
    ["no spaces, any case", "Rent=$1,200\nRENT * 12\n", [["RENT * 12", "= $14,400.00"]]],
    ["two names in one sum", "villa = £2,450\nflights = £800\n(villa + flights) / 5\n", [["(villa + flights) / 5", "= £650.00"]]],
    ["a plain number", "people = 4\n$100 / people\n", [["$100 / people", "= $25.00"]]],
    ["a unit, converted", "run = 5 km\nrun in mi\n", [["run in mi", "= 3.11 mi"]]],
    ["a name for a sum shows its answer", "villa = 2450\nflights = 800\ntrip = villa + flights\ntrip / 2\n", [["trip = villa + flights", "= 3,250"], ["trip / 2", "= 1,625"]]],
    ["a sum answered with Tab still names", "trip = 2000 + 450 = 2,450\ntrip * 2\n", [["trip * 2", "= 4,900"]]],
    ["used before it is named", "rent * 12\nrent = $1,200\n", []],
    ["named again from there on", "rate = 10\nrate * 2\nrate = 20\nrate * 2\n", [["rate * 2", "= 20"], ["rate * 2", "= 40"]]],
    ["a name alone works nothing out", "rent = $1,200\nrent\n", []],
    ["a sentence with a name in it", "rent = $1,200\nwe pay rent * 2\n", []],
    ["a word that is not a sum", "mood = good\n", []],
    ["a unit, a currency or a day is no name", "km = 5\nkm * 2\neur = 3\neur * 2\nfriday = 3\nfriday * 2\n", []],
    ["one letter is no name", "a = 5\na * 2\n", []],
    ["that converts the amount above", "5 km\nthat in mi\n", [["that in mi", "= 3.11 mi"]]],
    ["that works on the answer above", "25*4\nthat / 5\n", [["25*4", "= 100"], ["that / 5", "= 20"]]],
    ["that skips blank lines", "$10 * 3\n\nthat + $5\n", [["$10 * 3", "= $30.00"], ["that + $5", "= $35.00"]]],
    ["a sentence between clears that", "$10\nthe rest is later\nthat * 2\n", []],
    ["a heading clears that", "$10\n## Next\nthat * 2\n", []],
    ["that on the first line", "that * 2\n", []],
    ["that is no name", "that = 5\nthat * 2\n", []]
  ])("%s", (_name, doc, shownAnswers) => {
    expect(answers(doc)).toEqual(shownAnswers);
  });

  it.each([
    ["named amounts add up", "Bills:\n- rent = $1,200\n- power = $90\n", [["Bills:", "$1,290.00"]]],
    ["a line using names is not added again", "Trip:\n- villa = $2,450\n- flights = $800\n- villa + flights\n- (villa + flights) / 4\n- $50\n", [["Trip:", "$3,300.00"]]],
    ["a name for a plain number is no amount", "Trip:\n- people = 4\n- villa = $400\n- flights = $100\n- (villa + flights) / people\n", [["Trip:", "$500.00"]]],
    ["a named sum counts with its answer written in", "Scores:\n- round = 3 + 4 = 7\n- 2 * 5\n", [["Scores:", "17"]]],
    ["a line using that is not added again", "Run:\n- 5 km\n- 3 km\n- that in mi\n", [["Run:", "8 km"]]]
  ])("totals: %s", (_name, doc, sections) => {
    expect(totals(doc).sections).toEqual(sections);
  });
});

describe("currency rates", () => {
  const HOUR = 3600_000;
  // GET /rates calls while a note of `doc` is drawn, with rates fetched
  // `age` ago kept on the device (none when null).
  async function fetches(doc: string, age: number | null) {
    vi.resetModules();
    localStorage.clear();
    if (age != null) localStorage.setItem("aquamarine.currency-rates", JSON.stringify({ ...RATES, at: Date.now() - age }));
    const { currencyRates, wantRates } = await import("../src/line_values/rates");
    const { placeValues: place } = await import("../src/editor/line_values");
    let calls = 0;
    const fetch = async () => { calls++; return RATES; };
    place(sourceBlocks(doc), null, { on: () => true, options: () => opts({ rates: currencyRates() }), wantRates: () => wantRates(fetch) }, null);
    return calls;
  }
  it.each([
    ["rates 7 hours old, a conversion", "100 USD in EUR", 7 * HOUR, 1],
    ["rates 7 hours old, an amount", "- $4.50", 7 * HOUR, 1],
    ["rates 7 hours old, a sentence naming a currency", "lunch was 20 eur", 7 * HOUR, 1],
    ["no rates kept", "100 USD in EUR", null, 1],
    ["fresh rates", "100 USD in EUR", HOUR, 0],
    ["no currency in the note", "2 h + 30 min\nlunch", 7 * HOUR, 0]
  ])("%s", async (_name, doc, age, want) => {
    expect(await fetches(doc, age)).toBe(want);
  });
});

// A value's card starts with the value in its box; confirming it untouched
// must read back the same number on every device.
describe("a value's box", () => {
  it.each([
    ["en-US", 1250.5],
    ["en-IN", 125000],
    ["fr-FR", 1250],
    ["de-CH", 1250.25],
    ["de-DE", 1234567.5],
    ["en-AU", 12.345],
    ["fr-FR", -450],
    ["en-US", 0.0001],
    ["ar-EG", 1250.5],
    ["fa-IR", 1250],
    ["he-IL", -450]
  ])("%s %d", (tag, n) => {
    const locale = deviceLocale(tag);
    expect(typedValue(editableNumber(n, locale), locale)?.number).toBe(n);
  });

  it.each([
    ["2*150", 300, null],
    ["450 kcal", 450, "kcal"],
    ["1,5", 1.5, null],
    ["$12", 12, "USD"],
    ["lots", null, null]
  ])("reads %s", (text, number, unit) => {
    const t = typedValue(text, EN);
    expect(t && [t.number, t.unit]).toEqual(number == null ? null : [number, unit]);
  });
});

describe("remembered values", () => {
  const CALORIES = { preset: "calories", prompt: null, goal: null };
  const PROTEIN = { preset: "protein", prompt: null, goal: null };
  const plain = { account: "a1", spec: CALORIES, sealed: false };
  const fresh = async () => {
    vi.resetModules();
    return import("../src/line_values/ai_values");
  };

  it("keeps a value for the same line in the same workspace and spec only", async () => {
    localStorage.clear();
    const { rememberValue, rememberedValue } = await fresh();
    expect(rememberValue(plain, "- 2 eggs", { number: 140, unit: "kcal" })).toBe(true);
    expect(rememberedValue(plain, "2  Eggs")).toEqual({ number: 140, unit: "kcal" });
    expect(rememberedValue({ ...plain, spec: { ...CALORIES, goal: "2000 kcal" } }, "2 eggs")).toEqual({ number: 140, unit: "kcal" });
    expect(rememberedValue({ ...plain, spec: PROTEIN }, "2 eggs")).toBeNull();
    expect(rememberedValue({ ...plain, account: "a2" }, "2 eggs")).toBeNull();
  });

  it("keeps no line text where notes are encrypted", async () => {
    localStorage.clear();
    localStorage.setItem("aquamarine.remembered-values", JSON.stringify({ "secret plan": { number: 1, unit: "h" } }));
    const { rememberValue, rememberedValue } = await fresh();
    expect(rememberValue({ ...plain, sealed: true }, "secret lunch", { number: 900, unit: "kcal" })).toBe(false);
    expect(rememberedValue({ ...plain, sealed: true }, "secret lunch")).toBeNull();
    expect(Object.values({ ...localStorage }).join("\n")).not.toMatch(/secret/);
  });

  it("drops a workspace's values once its notes turn out to be encrypted", async () => {
    localStorage.clear();
    const { rememberValue, rememberedValue } = await fresh();
    const { forgetRemembered } = await import("../src/note_words");
    rememberValue(plain, "secret lunch", { number: 900, unit: "kcal" });
    rememberValue({ ...plain, account: "a2" }, "toast", { number: 80, unit: "kcal" });
    forgetRemembered("a1");
    expect(Object.values({ ...localStorage }).join("\n")).not.toMatch(/secret/);
    expect(rememberedValue({ ...plain, account: "a2" }, "toast")).toEqual({ number: 80, unit: "kcal" });
  });

  const KEY = "aquamarine.remembered-line-values";
  const PINNED = "encrypted_collections";
  const at = (account: string, words: string) => JSON.stringify([account, "calories", "", words]);
  const kcal = (number: number) => ({ number, unit: "kcal" });
  const stored = () => Object.keys(JSON.parse(localStorage.getItem(KEY) ?? "{}"));

  it("drops the values of every workspace recorded as encrypted as the app loads, signed out too", async () => {
    localStorage.clear();
    onTestFinished(() => localStorage.clear());
    localStorage.setItem(PINNED, JSON.stringify({ a1: { "aquamarine|pages": 1 }, a2: {}, a3: { "aquamarine|calendar_events": 1 } }));
    localStorage.setItem("aquamarine.remembered-values", JSON.stringify({ "secret plan": kcal(1) }));
    localStorage.setItem(KEY, JSON.stringify({ [at("a1", "secret lunch")]: kcal(900), [at("a2", "toast")]: kcal(80), [at("a3", "tea")]: kcal(2), "secret snack": kcal(5), '"secret tea"': kcal(5) }));
    vi.resetModules();
    await import("../src/store");
    expect(stored()).toEqual([at("a2", "toast"), at("a3", "tea")]);
    expect(Object.values({ ...localStorage }).join("\n")).not.toMatch(/secret/);
  });

  it("forgets them in a window that is open when another one finds the encryption, and writes none back", async () => {
    localStorage.clear();
    onTestFinished(() => localStorage.clear());
    const { rememberValue, rememberedValue } = await fresh();
    rememberValue(plain, "secret lunch", kcal(900));
    rememberValue({ ...plain, account: "a2" }, "toast", kcal(80));
    // The other window recorded it and cleaned up; its events are on their way.
    localStorage.setItem(PINNED, JSON.stringify({ a1: { "aquamarine|pages": 1 } }));
    localStorage.setItem(KEY, JSON.stringify({ [at("a2", "toast")]: kcal(80) }));
    rememberValue({ ...plain, account: "a2" }, "tea", kcal(2));
    expect(stored()).toEqual([at("a2", "toast"), at("a2", "tea")]);
    expect(rememberedValue(plain, "secret lunch")).toBeNull();
    // An older window writes them back.
    localStorage.setItem(KEY, JSON.stringify({ [at("a1", "secret lunch")]: kcal(900), [at("a2", "toast")]: kcal(80) }));
    window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    expect(stored()).toEqual([at("a2", "toast")]);
    expect(rememberedValue(plain, "secret lunch")).toBeNull();
    expect(rememberedValue({ ...plain, account: "a2" }, "toast")).toEqual(kcal(80));
  });

  it("forgets them on the storage event that says another window recorded the encryption", async () => {
    localStorage.clear();
    onTestFinished(() => localStorage.clear());
    const { rememberValue, rememberedValue } = await fresh();
    rememberValue(plain, "secret lunch", kcal(900));
    localStorage.setItem(PINNED, JSON.stringify({ a1: { "aquamarine|pages": 1 } }));
    window.dispatchEvent(new StorageEvent("storage", { key: PINNED }));
    expect(rememberedValue(plain, "secret lunch")).toBeNull();
    expect(stored()).toEqual([]);
  });
});

describe("the model's values in Edit", () => {
  it("asks with the words of inline code, and keeps a value for each line that differs only in them", async () => {
    vi.useFakeTimers();
    try {
      const KCAL: Record<string, number> = { "ate eggs and toast": 230, "ate beans and toast": 310 };
      const asked: string[] = [];
      const values = new ValueSuggester({
        request: async ({ paragraphs }) => {
          asked.push(...paragraphs.map((p) => p.text));
          return { suggestions: [], values: paragraphs.map((p) => ({ paragraph_id: p.id, number: KCAL[p.text], unit: "kcal", estimate: true })) };
        },
        allowed: () => ({ allowSealed: false }),
        pageId: () => "p1",
        changed: () => {}
      });
      const spec = { preset: "calories", prompt: null, goal: null };
      const lines = valueLines(richBlocks(fromMarkdown("ate `eggs` and toast\n\nate `beans` and toast\n\n`eggs`\n").doc)).filter((l) => l != null);
      values.want(spec, lines, null);
      await vi.advanceTimersByTimeAsync(2000);
      // The line of only code isn't sent.
      expect(asked).toEqual(["ate eggs and toast", "ate beans and toast"]);
      expect(lines.map((l) => values.value(spec, l)?.number)).toEqual([230, 310]);
    } finally {
      vi.useRealTimers();
    }
  });
});

// `values:` in the frontmatter, as written by hand or in Obsidian.
describe("values setting", () => {
  it.each([
    ["values: calories", { preset: "calories", prompt: null, goal: null }],
    ["values: Time log", { preset: "time_log", prompt: null, goal: null }],
    ["values: time-log", { preset: "time_log", prompt: null, goal: null }],
    ["values: 'calories; goal: 2000 kcal'", { preset: "calories", prompt: null, goal: "2000 kcal" }],
    ["values: \"custom: caffeine in mg\"", { preset: "custom", prompt: "caffeine in mg", goal: null }],
    ["values: \"Custom: steps; Goal: 10000 a day\"", { preset: "custom", prompt: "steps", goal: "10000 a day" }],
    ["values: weather", null],
    ["values: \"custom: \"", null],
    ["values:", null],
    ["tags: food", null]
  ])("%s", (line, spec) => {
    expect(readValuesSpec(properties(`---\n${line}\n---\nLunch\n`).values)).toEqual(spec);
  });

  it.each([
    { preset: "calories", prompt: null, goal: null },
    { preset: "protein", prompt: null, goal: "150 g" },
    { preset: "custom", prompt: "caffeine: mg, from \"coffee\"", goal: "400 mg # a day" }
  ])("writes $preset so it reads back the same", (spec) => {
    const body = setProperties("Lunch\n", { values: writeValuesSpec(spec) });
    expect(readValuesSpec(properties(body).values)).toEqual(spec);
  });
});
