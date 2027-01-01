// @vitest-environment jsdom
// The community Flashcards extension, run by the real host against the fake
// server: the cards it reads from notes, the FSRS schedule a rating gives,
// Undo, the review order and the Anki import.
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { Store } from "../../src/store";
import { fakeServer, memoryStorage } from "../fake_server.js";
import { ExtensionHost } from "../../src/extensions/host";
import { inlineSandbox } from "../../src/extensions/sandbox";
import { ownViews } from "../../src/view_routes";
import { fillHostParts } from "../../src/extensions/enhance";
import { CORE, keysFor } from "../../src/collection_keys";

vi.mock("../../src/platform.js", () => ({ openExternal: vi.fn(), localFs: () => null, inTauri: () => false, clientKind: () => "web" }));

const COMMUNITY = resolve(fileURLToPath(import.meta.url), "../../../../../community");
const settle = () => new Promise((r) => setTimeout(r, 0));
const NOTE = "00000000-0000-4000-8000-000000000001";

function communityFetch(url: string) {
  const path = new URL(url).pathname.replace(/^\/extensions\//, "");
  try {
    return Promise.resolve(new Response(readFileSync(resolve(COMMUNITY, path), "utf8"), { status: 200 }));
  } catch {
    return Promise.resolve(new Response("not here", { status: 404 }));
  }
}

async function cards(body: string) {
  const server = fakeServer({ pages: [{ id: NOTE, title: "Cell biology", body, updated_at: "2027-03-01T08:00:00Z" }] });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
  await host.load();
  await host.install((await host.index()).find((e) => e.id === "flashcards")!);
  await host.enable("flashcards");
  await settle();
  await settle();
  const records = () => server.state.records.filter((r: any) => r.extension_id === "flashcards").map((r: any) => r.data);
  const page = async (path: string) => {
    const div = document.createElement("div");
    div.innerHTML = await host.renderView("flashcards", "flashcards", path);
    return div;
  };
  const editNote = async (next: string) => {
    await server.fetch(`https://s/api/v1/pages/${NOTE}`, { method: "PATCH", body: JSON.stringify({ body: next }) });
    await store.refresh();
  };
  const act = (name: string, data: Record<string, unknown>, path = "") => host.viewAction("flashcards", "flashcards", name, data, path);
  const cardId = () => server.state.records.find((r: any) => r.extension_id === "flashcards")!.id as string;
  return { server, host, records, page, editNote, act, cardId };
}

const at = (time: string) => vi.setSystemTime(new Date(time));

afterEach(async () => {
  vi.useRealTimers();
  // A view that read a note body renders again 50 ms later (BODIES_SETTLE in
  // host.ts); that timer must fire before jsdom is torn down.
  await new Promise((r) => setTimeout(r, 60));
});

// The versions from before Flashcards was a part of Study.
function before(store: Store, id: string, version: string) {
  const saved = JSON.parse(store.read(`ext:a1:${id}`)!);
  const { parts: _parts, partOf: _partOf, ...manifest } = saved.manifest;
  store.write(`ext:a1:${id}`, JSON.stringify({ ...saved, manifest: { ...manifest, version } }));
  store.write(`ext_registered:a1:${id}`, version);
}

describe("flashcards as a part of Study", () => {
  const current = (id: string) => JSON.parse(readFileSync(resolve(COMMUNITY, id, "manifest.json"), "utf8")).version;
  const bothOn = () => [[current("study"), true, true, null], [current("flashcards"), true, true, null]];
  const scopesOf = (server: any, id: string) => server.state.devices.filter((d: any) => d.extension_id === id).map((d: any) => d.scopes).at(-1);

  // `versions`: what an app from before parts has; it may have the new
  // ones already, without the fields it doesn't know.
  async function updated(on: string[], versions = { flashcards: "0.1.4", study: "0.1.9" }) {
    const s = await cards("- Which enzyme unwinds DNA? :: Helicase");
    const store = s.host.store;
    await s.page("");
    await s.act("grade", { value: `${s.cardId()}:3` });
    if (!on.includes("flashcards")) await s.host.disable("flashcards");
    before(store, "flashcards", versions.flashcards);
    if (on.includes("study")) {
      await s.host.install((await s.host.index()).find((e) => e.id === "study")!);
      before(store, "study", versions.study);
      const manifest = JSON.parse(store.read("ext:a1:study")!).manifest;
      s.host.installed.get("study")!.manifest = { ...manifest, parts: {} };
      await s.host.enable("study");
    }
    const kept = JSON.stringify(s.server.state.records);
    await store.refresh();
    const again = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox, autoUpdate: true });
    await again.load();
    await vi.waitFor(() => expect(again.states().find((e) => e.id === "flashcards")!.manifest.partOf).toBe("study"));
    await new Promise((r) => setTimeout(r, 50));
    const state = (id: string) => { const e = again.states().find((e) => e.id === id); return e ? [e.manifest.version, e.enabled, e.running, e.error] : null; };
    return { ...s, store, again, kept, state };
  }

  it("brings Study on for a member who had Flashcards, with the same cards, and opens Cards the first time only", async () => {
    const { server, again, kept, state, store } = await updated(["flashcards"]);
    expect([state("study"), state("flashcards")]).toEqual(bothOn());
    expect(JSON.stringify(server.state.records)).toBe(kept);
    // Study's own token never reads notes: with that scope it could not
    // write tasks or events while notes are end-to-end encrypted.
    expect(scopesOf(server, "study")).not.toContain("read:notes");
    expect(ownViews(store).map((v) => v.extensionId)).toEqual(["study"]);
    expect([again.takeFirst("study"), again.takeFirst("study")]).toEqual(["flashcards", null]);
    // Off means both, and the next check brings neither back.
    await again.disable("study");
    await again.autoUpdate(true);
    expect([state("study")![1], state("flashcards")![1]]).toEqual([false, false]);
    expect(JSON.stringify(server.state.records)).toBe(kept);
  });

  it("updates Study without a question where both were on, and asks where it was on alone", async () => {
    const both = await updated(["flashcards", "study"]);
    expect([both.state("study"), both.state("flashcards")]).toEqual(bothOn());
    const ahead = await updated(["flashcards", "study"], { flashcards: "0.2.1", study: "0.2.0" });
    expect(Object.keys(ahead.again.installed.get("study")!.manifest.parts)).toEqual(["flashcards"]);
    await vi.waitFor(() => expect(ownViews(ahead.store).map((v) => v.extensionId)).toEqual(["study"]));
    const alone = await updated(["study"]);
    expect(alone.state("study")).toEqual(["0.1.9", true, true, null]);
    expect(alone.state("flashcards")![1]).toBe(false);
    const entry = (await alone.again.index()).find((e) => e.id === "study")!;
    await alone.again.install(entry);
    expect(alone.again.missingScopes("study")).toEqual(["read:notes"]);
    await alone.again.grantScopes("study");
    expect(alone.state("flashcards")).toEqual(["0.2.1", true, true, null]);
    expect(JSON.stringify(alone.server.state.records)).toBe(alone.kept);
  });

  it("keeps a deck's course when its note is renamed, and its cards when the course is deleted", async () => {
    const { again, server, store, cardId } = await updated(["flashcards"]);
    const study = async (name: string, data: Record<string, unknown>, path = "") => again.viewAction("study", "study", name, data, path);
    const text = async (id: string, path: string) => {
      const div = document.createElement("div");
      div.innerHTML = await again.renderView(id, id, path);
      return div;
    };
    const course = (await study("save", { "f.name": "Bio" }, "new")).path;
    expect((await study("move_deck", { course }, `deck/${NOTE}`)).path).toBe("ext/flashcards");
    await study("save", { "f.name": "Biology" }, `${course}/edit`);
    await server.fetch(`https://s/api/v1/pages/${NOTE}`, { method: "PATCH", body: JSON.stringify({ title: "Enzymes" }) });
    await store.refresh();
    const headings = async () => [...(await text("flashcards", "")).querySelectorAll("h2, li strong")].map((el) => el.firstChild!.textContent!.trim());
    expect(await headings()).toEqual(["Biology", "Enzymes"]);
    expect((await text("study", course)).querySelector("h2")!.textContent).toContain("Cards");
    const stability = () => server.state.records.find((r: any) => r.id === cardId())!.data.stability;
    const card = stability();
    await study("delete_course", { value: course }, course);
    expect(await headings()).toEqual(["Enzymes"]);
    expect(card).toBeGreaterThan(0);
    expect(stability()).toBe(card);
    await expect(again.call("word-count", "records.list", ["flashcards/cards"])).rejects.toThrow();
  });

  it("gives Study no text of cards while notes are end-to-end encrypted, and still draws their decks", async () => {
    const { again, server, store } = await updated(["flashcards"]);
    const course = (await again.viewAction("study", "study", "save", { "f.name": "Bio" }, "new")).path;
    await again.viewAction("study", "study", "move_deck", { course }, `deck/${NOTE}`);
    server.state.encrypted[CORE] = { pages: 1 };
    await keysFor(store).ready(true);
    const rows = await again.call("study", "records.list", ["flashcards/cards"]) as { id: string; data: Record<string, unknown> }[];
    const one = await again.call("study", "records.get", ["flashcards/cards", rows[0].id]);
    expect(JSON.stringify([rows, one])).not.toMatch(/enzyme|Helicase|Cell biology/i);
    expect(Object.keys(rows[0].data).sort()).toEqual(["deck", "due", "introduced", "note_id", "state"]);
    await expect(again.call("study", "records.list", ["flashcards/cards", { query: "Helicase" }])).rejects.toThrow(/cannot read it/);
    const drawn = await fillHostParts(await again.renderView("study", "study", course), store, "study");
    expect(drawn).toContain("<strong>Cell biology</strong>");
    // A field's text comes back to the extension with its next action.
    expect(await fillHostParts(`<textarea>${rows[0].data.deck}</textarea>`, store, "study")).not.toContain("Cell biology");
    await expect(again.call("study", "tasks.create", [{ title: "Lab report" }])).resolves.toMatchObject({ title: "Lab report" });
  });

  it("brings back neither of the two that an older app turned off", async () => {
    // What an older app does: one approval goes, the other stays.
    const off = async (s: { store: Store; again: ExtensionHost }, id: string) => {
      s.store.setExtensionApprovals({ [id]: null });
      await new Promise((r) => setTimeout(r, 50));
      await s.again.autoUpdate(true);
      await new Promise((r) => setTimeout(r, 50));
    };
    const study = await updated(["flashcards"]);
    await off(study, "study");
    expect([study.state("study")![1], study.state("flashcards")![1]]).toEqual([false, false]);
    const part = await updated(["flashcards"]);
    await off(part, "flashcards");
    expect([part.state("study")![1], part.state("flashcards")![1]]).toEqual([true, false]);
    await part.again.enable("study");
    expect(part.state("flashcards")![1]).toBe(true);
  });

  it("turns no cards on while Study waits for its access to be allowed", async () => {
    const s = await updated(["study"]);
    await s.again.install((await s.again.index()).find((e) => e.id === "study")!);
    s.store.write("ext_joining:a1:study", "1");
    await s.again.autoUpdate(true);
    expect(s.state("flashcards")![1]).toBe(false);
  });

  it("lets a pair from another index neither replace an extension nor read the text of notes", async () => {
    const s = await cards("- Which enzyme unwinds DNA? :: Helicase");
    await s.host.disable("flashcards");
    const official = s.host.installed.get("flashcards")!.code;
    const made = (id: string, extra: object) => ({ id, name: id, version: "1.0.0", minAppVersion: "0.1.0", main: "main.js", scopes: [], ...extra });
    const cardsOf = { cards: { schema: { type: "object", properties: { front: { type: "string" } } } } };
    const manifests: Record<string, object> = {
      taker: made("taker", { parts: { flashcards: ["read:notes"] } }),
      flashcards: made("flashcards", { partOf: "taker", scopes: ["read:notes"], collections: cardsOf }),
      whole: made("whole", { scopes: ["write:tasks"], parts: { reader: ["read:notes"] } }),
      reader: made("reader", { partOf: "whole", scopes: ["read:notes"], collections: cardsOf }),
      constructor: made("constructor", { partOf: "whole" })
    };
    s.host.setIndexUrl("https://other.example/index.json");
    s.host.fetchFn = ((url: string) => {
      const id = new URL(url).pathname.split("/")[1];
      return Promise.resolve(new Response(url.includes("index.json") ? JSON.stringify(Object.keys(manifests).map((id) => ({ id, name: id, url: `${id}/` }))) : url.includes("manifest.json") ? JSON.stringify(manifests[id]) : "", { status: 200 }));
    }) as typeof fetch;
    const install = async (id: string) => s.host.install((await s.host.index()).find((e) => e.id === id)!);
    await install("taker");
    await expect(s.host.enable("taker")).rejects.toThrow(/Uninstall the other copy/);
    expect(s.host.installed.get("flashcards")).toMatchObject({ official: true, code: official });
    await install("whole");
    await s.host.enable("whole");
    await install("constructor");
    await s.host.enable("constructor");
    await s.host.call("reader", "records.create", ["cards", { front: "Helicase" }]);
    expect(await s.host.call("whole", "records.list", ["reader/cards"])).toHaveLength(1);
    await expect(s.host.call("constructor", "records.list", ["whole/any"])).rejects.toThrow(/declares no collection/);
    expect(s.host.wholeNaming("constructor")).toBeNull();
    s.server.state.encrypted[CORE] = { pages: 1 };
    await keysFor(s.host.store).ready(true);
    await expect(s.host.call("whole", "records.list", ["reader/cards"])).rejects.toThrow(/cannot read it/);
  });
});

describe("flashcards extension", () => {
  it("stays in a deck without a note after the card its address names", async () => {
    const s = await cards("- Which enzyme unwinds DNA? :: Helicase");
    const card = await s.host.call("flashcards", "records.create", ["cards", { front: "gato", back: "cat", deck: "Spanish" }]) as { id: string };
    const { path } = await s.act("grade", { value: `${card.id}:3` }, `deck/${card.id}/${card.id}`);
    expect(path).toBe(`deck/${card.id}`);
  });

  it("reads question :: answer lines and cloze deletions from a note, outside code", async () => {
    const s = await cards([
      "# Week 3",
      "- Which enzyme unwinds DNA? :: Helicase",
      "1. What joins Okazaki fragments? :: DNA ligase",
      "The {{c1::mitochondria}} makes {{c2::ATP::a molecule}}.",
      "Which enzyme unwinds DNA? :: Helicase",
      "`a :: b` in code is not a card",
      "use std::io; is not a card",
      "```",
      "x :: y",
      "```"
    ].join("\n"));
    await s.page("");
    expect(s.records().map((d: any) => [d.front, d.back ?? null, d.cloze ?? null, d.deck])).toEqual([
      ["Which enzyme unwinds DNA?", "Helicase", null, "Cell biology"],
      ["What joins Okazaki fragments?", "DNA ligase", null, "Cell biology"],
      ["The {{c1::mitochondria}} makes {{c2::ATP::a molecule}}.", null, 1, "Cell biology"],
      ["The {{c1::mitochondria}} makes {{c2::ATP::a molecule}}.", null, 2, "Cell biology"]
    ]);

    const front = (await s.page("review")).querySelector(".flashcard-face")!.textContent;
    expect(front).toBe("Which enzyme unwinds DNA?");
  });

  it("keeps a card's schedule when its answer changes, and starts again when its question changes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at("2027-03-01T09:00:00Z");
    const s = await cards("Which enzyme unwinds DNA? :: Helicase");
    await s.page("");
    const id = s.cardId();
    await s.act("grade", { value: `${id}:4` }, `review/${id}`);

    await s.editNote("Which enzyme unwinds DNA? :: DNA helicase");
    await s.page("");
    expect(s.records()).toEqual([expect.objectContaining({ back: "DNA helicase", state: "review", reps: 1 })]);

    await s.editNote("What unwinds the double helix? :: DNA helicase");
    await s.page("");
    expect(s.records()).toEqual([expect.not.objectContaining({ state: expect.anything() })]);
  });

  it.each([
    // FSRS-6 with py-fsrs's defaults: a new card's first Good is the 10 minute
    // step, the second graduates it with its stability (2.3065 days) as the
    // interval; Easy graduates at once with w[3] (8.2956 days).
    ["Good, Good", [3, 3], "review", "2027-03-03T09:10:00.000Z"],
    ["Again", [1], "learning", "2027-03-01T09:01:00.000Z"],
    ["Hard", [2], "learning", "2027-03-01T09:05:30.000Z"],
    ["Easy", [4], "review", "2027-03-09T09:00:00.000Z"]
  ])("schedules a new card rated %s", async (_label, ratings, state, due) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at("2027-03-01T09:00:00Z");
    const s = await cards("Which enzyme unwinds DNA? :: Helicase");
    await s.page("");
    const id = s.cardId();
    for (const [i, r] of ratings.entries()) {
      if (i) at("2027-03-01T09:10:00Z");
      await s.act("grade", { value: `${id}:${r}` }, "review");
    }
    expect(s.records()[0]).toMatchObject({ state, due, introduced: "2027-03-01" });
  });

  it("puts a forgotten review card back into relearning, and Undo restores its schedule", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at("2027-03-01T09:00:00Z");
    const s = await cards("Which enzyme unwinds DNA? :: Helicase");
    await s.page("");
    const id = s.cardId();
    await s.act("grade", { value: `${id}:4` }, "review");
    const reviewed = { ...s.records()[0] };

    at("2027-03-09T09:00:00Z");
    const shown = await s.page("review");
    expect([...shown.querySelectorAll(".flashcard-grades small")].map((e) => e.textContent)).toEqual([]);
    const answered = await s.page(`review/${id}`);
    // Worked by hand from the FSRS-6 formulas: stability 8.2956 and
    // difficulty 1 after Easy, retrievability 0.9025 eight days later.
    expect([...answered.querySelectorAll(".flashcard-grades button")].map((b) => b.textContent)).toEqual(["Again10m", "Hard27d", "Good39d", "Easy2mo"]);

    const outcome = await s.act("grade", { value: `${id}:1` }, `review/${id}`);
    expect(s.records()[0]).toMatchObject({ state: "relearning", step: 0, lapses: 1, due: "2027-03-09T09:10:00.000Z" });

    const undo = (outcome.toast as { undo: { action: string; value: string } }).undo;
    await s.host.viewAction("flashcards", "flashcards", undo.action, { value: undo.value }, "review");
    expect(s.records()[0]).toEqual(reviewed);
  });

  it("imports Anki's plain text export into a note whose lines become cards", async () => {
    const s = await cards("");
    const outcome = await s.act("import", {
      deck: "Spanish",
      text: "#separator:tab\n#html:true\nhola\thello\n<b>gato</b>\tcat<br>(animal)\nEl {{c1::perro}} ladra.\t\n\n"
    }, "import");
    expect(outcome.toast).toMatchObject({ text: "Imported 3 cards into Spanish" });
    const note = s.server.state.pages.find((p: any) => p.title === "Spanish");
    expect(note.body).toBe("# Spanish\n\n- hola :: hello\n- gato :: cat (animal)\n- El {{c1::perro}} ladra.\n");
    expect(s.records().map((d: any) => [d.front, d.deck])).toEqual([["hola", "Spanish"], ["gato", "Spanish"], ["El {{c1::perro}} ladra.", "Spanish"]]);
  });
});
