import { describe, it, expect } from "vitest";
import {
  apply, inPeople, linkShown, parseAnswer, propose, undo,
  type Found, type PeopleApi, type PersonRecord, type Proposal, type Span
} from "../src/people_proposals";

// The fixture People list of the plan's test table, the signed-in person,
// and the memory note's "Where I live" answer.
const PEOPLE: PersonRecord[] = [
  { id: "samantha", name: "Samantha Lee", nickname: "", other_names: [], kind: "", relationships: [] },
  { id: "ana", name: "Ana Ruiz", nickname: "", other_names: [], kind: "coworker", relationships: [] },
  { id: "priya", name: "Priya Natarajan", nickname: "", other_names: [], kind: "", relationships: [] }
];
const OPTIONS = { self: "Robin Hale", places: ["Leeds, in a flat near the canal"] };

// What the person sees: rows to add, the "Not added" line, and the
// relationship lines, as text.
function shown(p: Proposal) {
  const name = (i: number) => (p.rows[i].linked && p.rows[i].candidate ? p.rows[i].candidate!.name : p.rows[i].name);
  return {
    rows: p.rows.filter((r) => !r.dropped && !inPeople(r)).map((r) =>
      `${r.linked && r.candidate ? `${r.candidate.name} = in People` : r.name}${r.relation ? ` (${r.relation})` : ""}${!r.linked && r.candidate ? ` or ${r.candidate.name}?` : ""}`),
    left: [...p.rows.filter((r) => r.dropped).map((r) => r.name), ...p.rows.filter((r) => !r.dropped && inPeople(r)).map((r) => `${r.name} (in People)`), ...p.skipped],
    links: p.links.filter((l) => linkShown(p, l)).map((l) => `${name(l.from)} is ${name(l.to)}'s ${l.kind}`)
  };
}

const span = (text: string, words: string, from = 0): Span => {
  const at = text.indexOf(words, from);
  if (at < 0) throw new Error(`${words} is not in ${text}`);
  return [at, at + words.length];
};

// A `/ai/people` reply as the server checks it: names with the words they
// were found at. `[name, words, relation, confidence]`.
function reply(text: string, people: [string, string, string?, number?][], relations: [number, number, string][] = [], groups: string[] = []): Found {
  return {
    people: people.map(([name, words, relation = "", confidence = 0.9]) => ({ name, span: span(text, words), relation, confidence })),
    relations: relations.map(([from, to, kind]) => ({ from, to, kind })),
    skipped: groups.map((g) => ({ text: g, span: span(text, g), reason: "group" as const }))
  };
}

type Seen = ReturnType<typeof shown>;
type Row = { answer: string; ai: (text: string) => Found; expected: Partial<Seen>; parser?: Partial<Seen> };

const MESSY = "sammy my sister obvs, ana frm work, mum n dad most sundays, the climbing crew, jo from leeds";
const NAMES = Array.from({ length: 25 }, (_, i) => `Person${String.fromCharCode(65 + i)}`);

// The plan's test table. `parser` only where the parser differs.
const TABLE: Row[] = [
  { answer: "Sam, my sister; Ana from work", ai: (t) => reply(t, [["Sam", "Sam", "sister"], ["Ana", "Ana", "coworker"]]),
    expected: { rows: ["Sam (sister) or Samantha Lee?"], left: ["Ana (in People)"], links: [] } },
  { answer: "mostly just my sister sam", ai: (t) => reply(t, [["Sam", "sam", "sister"]]),
    expected: { rows: ["Sam (sister) or Samantha Lee?"] } },
  { answer: MESSY, ai: (t) => reply(t, [["Sammy", "sammy", "sister"], ["Ana", "ana", "coworker"], ["Mum", "mum", "mother"], ["Dad", "dad", "father"], ["Jo", "jo"]], [], ["the climbing crew"]),
    expected: { rows: ["Sammy (sister) or Samantha Lee?", "Mum (mother)", "Dad (father)", "Jo"], left: ["Ana (in People)", "the climbing crew"], links: [] } },
  { answer: "my mum and dad", ai: (t) => reply(t, [["Mum", "mum", "mother"], ["Dad", "dad", "father"]]),
    expected: { rows: ["Mum (mother)", "Dad (father)"], links: [] } },
  { answer: "Sam (sister) and her partner Ben who I also work with", ai: (t) => reply(t, [["Sam", "Sam", "sister"], ["Ben", "Ben", "coworker"]], [[1, 0, "partner"]]),
    expected: { rows: ["Sam (sister) or Samantha Lee?", "Ben (coworker)"], links: ["Ben is Sam's partner"] } },
  { answer: "Priya", ai: (t) => reply(t, [["Priya", "Priya"]]),
    expected: { rows: ["Priya Natarajan = in People"], left: [] } },
  { answer: "people in Leeds", ai: (t) => reply(t, [], [], ["people in Leeds"]),
    expected: { rows: [], left: ["people in Leeds"] } },
  { answer: "Leeds", ai: (t) => reply(t, [["Leeds", "Leeds", "", 0.3]]),
    expected: { rows: [], left: ["Leeds"] } },
  { answer: "my bf Tomás & his sister Inés", ai: (t) => reply(t, [["Tomás", "Tomás", "boyfriend"], ["Inés", "Inés"]], [[1, 0, "sister"]]),
    expected: { rows: ["Tomás (boyfriend)", "Inés"], links: ["Inés is Tomás's sister"] } },
  { answer: "Grandma Rose, Dr Okafor (GP), Coach Mike", ai: (t) => reply(t, [["Grandma Rose", "Grandma Rose", "grandmother"], ["Dr Okafor", "Dr Okafor", "GP"], ["Mike", "Mike", "coach"]]),
    expected: { rows: ["Grandma Rose (grandmother)", "Dr Okafor (GP)", "Mike (coach)"] },
    parser: { rows: ["Grandma Rose (grandmother)", "Dr Okafor (GP)", "Coach Mike"] } },
  { answer: "Ana is Sam's partner", ai: (t) => reply(t, [["Ana", "Ana"], ["Sam", "Sam"]], [[0, 1, "partner"]]),
    expected: { rows: ["Sam or Samantha Lee?"], left: ["Ana (in People)"], links: ["Ana Ruiz is Sam's partner"] } },
  { answer: "my sistr Sam, cowrker Ana", ai: (t) => reply(t, [["Sam", "Sam", "sister"], ["Ana", "Ana", "coworker"]]),
    expected: { rows: ["Sam (sister) or Samantha Lee?"], left: ["Ana (in People)"] } },
  { answer: "- Sam\n- Ana\n- Jo", ai: (t) => reply(t, [["Sam", "Sam"], ["Ana", "Ana"], ["Jo", "Jo"]]),
    expected: { rows: ["Sam or Samantha Lee?", "Jo"], left: ["Ana (in People)"] } },
  { answer: "Sam, sam, SAM", ai: (t) => reply(t, [["Sam", "Sam"]]),
    expected: { rows: ["Sam or Samantha Lee?"] } },
  { answer: "Robin (me), Sam", ai: (t) => reply(t, [["Robin", "Robin"], ["Sam", "Sam"]]),
    expected: { rows: ["Sam or Samantha Lee?"], left: [] } },
  { answer: "nobody really, I work from home", ai: (t) => reply(t, []),
    expected: { rows: [], left: [], links: [] } },
  { answer: "Sam, Sam's kids Leo and Mia", ai: (t) => reply(t, [["Sam", "Sam"], ["Leo", "Leo"], ["Mia", "Mia"]], [[1, 0, "child"], [2, 0, "child"]]),
    expected: { rows: ["Sam or Samantha Lee?", "Leo", "Mia"], links: ["Leo is Sam's child", "Mia is Sam's child"] } },
  { answer: "Jen (wife) — Jen's dad Bill", ai: (t) => reply(t, [["Jen", "Jen", "wife"], ["Bill", "Bill"]], [[1, 0, "father"]]),
    expected: { rows: ["Jen (wife)", "Bill"], links: ["Bill is Jen's father"] } },
  { answer: "Priya and Tom, my flatmates", ai: (t) => reply(t, [["Priya", "Priya", "flatmate"], ["Tom", "Tom", "flatmate"]]),
    expected: { rows: ["Priya Natarajan = in People (flatmate)", "Tom (flatmate)"], links: [] } },
  { answer: "my flatmates Priya and Tom", ai: (t) => reply(t, [["Priya", "Priya", "flatmate"], ["Tom", "Tom", "flatmate"]]),
    expected: { rows: ["Priya Natarajan = in People (flatmate)", "Tom (flatmate)"], links: [] } },
  { answer: NAMES.join(", "), ai: (t) => reply(t, NAMES.map((n) => [n, n] as [string, string])),
    expected: { rows: NAMES.slice(0, 20) } }
];

describe("people named in an answer", () => {
  it.each(TABLE.map((r, i) => [i + 1, r] as const))("row %i: with the AI's reply", (_, row) => {
    const seen = shown(propose(row.ai(row.answer), row.answer, PEOPLE, OPTIONS));
    expect(seen).toMatchObject(row.expected);
  });

  it.each(TABLE.map((r, i) => [i + 1, r] as const))("row %i: with the plain parser", (_, row) => {
    const seen = shown(propose(parseAnswer(row.answer), row.answer, PEOPLE, OPTIONS));
    expect(seen).toMatchObject(row.parser ?? row.expected);
  });

  it("keeps the words as typed for the memory note's links", () => {
    const p = propose(parseAnswer(MESSY), MESSY, PEOPLE, OPTIONS);
    expect(p.rows.map((r) => r.typed)).toEqual(["sammy", "ana", "mum", "dad", "jo"]);
  });

  it("offers one of several people with the same first name without picking one", () => {
    const two = [...PEOPLE, { id: "sam2", name: "Sam Okoro", nickname: "", other_names: [], kind: "", relationships: [] }, { id: "sam3", name: "Sam Park", nickname: "", other_names: [], kind: "", relationships: [] }];
    const [row] = propose(parseAnswer("Sam"), "Sam", two).rows;
    expect([row.linked, row.candidate?.name]).toEqual([false, "Sam Okoro"]);
    const [byNickname] = propose(parseAnswer("Bean"), "Bean", [{ id: "b", name: "Beatrice Ng", nickname: "Bean", other_names: [], kind: "", relationships: [] }]).rows;
    expect([byNickname.linked, byNickname.candidate?.id]).toEqual([true, "b"]);
    const ng = (id: string) => ({ id, name: `${id} Ng`, nickname: "", other_names: ["Bean"], kind: "", relationships: [] });
    const other = (records: PersonRecord[]) => propose(parseAnswer("Bean"), "Bean", records).rows.map((r) => [r.linked, r.candidate?.id]);
    expect([other([ng("Bea")]), other([ng("Bea"), ng("Tom")])]).toEqual([[[true, "Bea"]], [[false, "Bea"]]]);
    expect(other([ng("Tom"), { ...ng("Bea"), nickname: "bean", other_names: [] }])).toEqual([[true, "Bea"]]);
  });
});

// People's records in memory, as the host's records calls would keep them.
function fakePeople(seed: PersonRecord[], failOn?: string) {
  const records = new Map(seed.map((r) => [r.id, { name: r.name, ...(r.kind && { close: { kind: r.kind } }), relationships: r.relationships } as Record<string, unknown>]));
  let next = 0;
  const api: PeopleApi = {
    async get(id) { const data = records.get(id); if (!data) throw new Error("not found"); return { id, data: structuredClone(data) }; },
    async create(data) {
      if (failOn && data.name === failOn) throw new Error("offline");
      const id = `new${++next}`;
      records.set(id, structuredClone(data));
      return { id, data };
    },
    async update(id, data) {
      const now = records.get(id)!;
      for (const [k, v] of Object.entries(data)) if (v === null) delete now[k]; else now[k] = structuredClone(v);
    },
    async remove(id) { records.delete(id); }
  };
  const byName = (name: string) => [...records.entries()].find(([, d]) => d.name === name);
  return { api, records, byName };
}

describe("writing to People", () => {
  it("puts a relationship on both people, with People's inverse, and only one side without one", async () => {
    const text = "Jen (wife) — Jen's dad Bill, Ana is Jen's flatmate";
    const people = fakePeople(PEOPLE);
    const { error } = await apply(propose(parseAnswer(text), text, PEOPLE), people.api);
    expect(error).toBeNull();
    const [jen, jenData] = people.byName("Jen")!;
    const [bill, billData] = people.byName("Bill")!;
    expect(jenData).toEqual({ name: "Jen", close: { kind: "wife" }, relationships: [{ person_id: bill, kind: "father" }, { person_id: "ana", kind: "flatmate" }] });
    expect(billData).toEqual({ name: "Bill", relationships: [{ person_id: jen, kind: "child" }] });
    expect(people.records.get("ana")!.relationships).toEqual([]);
  });

  it("fills in what a matched person is only while it is still empty, and skips a pair already linked", async () => {
    const seed = [...PEOPLE, { id: "ben", name: "Ben Ito", nickname: "", other_names: [], kind: "", relationships: [{ person_id: "priya", kind: "partner" }] }];
    const text = "Priya (friend), Ben Ito is Priya's partner";
    const people = fakePeople(seed);
    const p = propose(parseAnswer(text), text, seed);
    expect(p.rows.map((r) => [r.name, r.linked])).toEqual([["Priya", true], ["Ben Ito", true]]);
    const set = await apply(p, people.api);
    expect(set.applied.updated.map((u) => [u.id, u.kind])).toEqual([["priya", "friend"]]);
    expect(people.records.get("priya")).toMatchObject({ close: { kind: "friend" }, relationships: [] });

    const later = fakePeople(seed);
    await later.api.update("priya", { close: { kind: "neighbour" } });
    const again = await apply(p, later.api);
    expect(again.applied.updated).toEqual([]);
    expect(later.records.get("priya")!.close).toEqual({ kind: "neighbour" });
  });

  it("takes back what Add wrote, and only that", async () => {
    const text = "Sam (sister) and her partner Ben, Priya (friend)";
    const seed = PEOPLE.map((r) => (r.id === "priya" ? { ...r, relationships: [{ person_id: "ana", kind: "coworker" }] } : r));
    const people = fakePeople(seed);
    const before = structuredClone([...people.records.entries()]);
    const { applied } = await apply(propose(parseAnswer(text), text, seed), people.api);
    expect(applied.created.map((c) => c.row.name)).toEqual(["Sam", "Ben"]);
    await undo(applied, people.api);
    expect([...people.records.entries()]).toEqual(before);
  });

  it("stops at a failed write and keeps what was written for Undo", async () => {
    const text = "Sam, Ben, Jo";
    const people = fakePeople([], "Ben");
    const { applied, error } = await apply(propose(parseAnswer(text), text, []), people.api);
    expect(error?.message).toBe("offline");
    expect(applied.created.map((c) => c.row.name)).toEqual(["Sam"]);
    expect([...people.records.values()].map((d) => d.name)).toEqual(["Sam"]);
  });

  it("writes nothing for rows taken off the list", async () => {
    const text = "Sam, Ben is Sam's partner";
    const people = fakePeople([]);
    const p = propose(parseAnswer(text), text, []);
    p.rows[0].dropped = true;
    await apply(p, people.api);
    expect([...people.records.values()]).toEqual([{ name: "Ben" }]);
  });
});
