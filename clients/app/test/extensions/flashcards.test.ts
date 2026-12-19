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

describe("flashcards extension", () => {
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
