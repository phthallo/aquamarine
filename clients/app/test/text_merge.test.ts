// @vitest-environment jsdom
// Two people editing one note at once: lines and words each changed are
// merged into the note, and only edits that overlap go to a conflict copy.
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { mergeLines } from "../src/text_merge";
import { mergeWords } from "../src/word_merge";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";
import { keysFor } from "../src/collection_keys";

// Both devices use the one device key the fake server approves.
vi.mock("../src/device_key", async (load) => {
  const real = await load<typeof import("../src/device_key")>();
  let shared: ReturnType<typeof real.deviceKeys> | undefined;
  return { ...real, deviceKeys: () => (shared ??= real.deviceKeys()) };
});

const signedIn = { server: "https://s", token: "tok", account: "a1" };

describe("mergeLines", () => {
  const base = "alpha\n\nbravo\n\ncharlie\n\ndelta\n";
  it.each([
    ["each side changed a different line", "alpha ANN\n\nbravo\n\ncharlie\n\ndelta\n", "alpha\n\nbravo\n\ncharlie\n\ndelta BEN\n", "alpha ANN\n\nbravo\n\ncharlie\n\ndelta BEN\n"],
    ["interleaved: lines added and changed on both sides", "alpha\nnew A\n\nbravo\n\ncharlie C\n\ndelta\n", "alpha\n\nbravo B\nnew B\n\ncharlie\n\ndelta\n", "alpha\nnew A\n\nbravo B\nnew B\n\ncharlie C\n\ndelta\n"],
    ["both deleted the same line", "alpha\n\n\ncharlie\n\ndelta\n", "alpha\n\n\ncharlie\n\ndelta\n", "alpha\n\n\ncharlie\n\ndelta\n"],
    ["one deleted a line, the other changed another", "alpha\n\n\ncharlie\n\ndelta\n", "alpha\n\nbravo\n\ncharlie\n\ndelta!\n", "alpha\n\n\ncharlie\n\ndelta!\n"],
    ["both made the same change", "alpha!\n\nbravo\n\ncharlie\n\ndelta\n", "alpha!\n\nbravo\n\ncharlie\n\ndelta\n", "alpha!\n\nbravo\n\ncharlie\n\ndelta\n"],
    ["a last line with no line break", "alpha\n\nbravo\n\ncharlie\n\ndelta", "alpha?\n\nbravo\n\ncharlie\n\ndelta\n", "alpha?\n\nbravo\n\ncharlie\n\ndelta"]
  ])("merges when %s", (_, mine, theirs, merged) => {
    expect(mergeLines(base, mine, theirs)).toBe(merged);
    expect(mergeLines(base, theirs, mine)).toBe(merged);
  });

  it.each([
    ["both changed the same line", "alpha ANN\n\nbravo\n\ncharlie\n\ndelta\n", "alpha BEN\n\nbravo\n\ncharlie\n\ndelta\n"],
    ["one changed a line the other deleted", "alpha\n\nbravo!\n\ncharlie\n\ndelta\n", "alpha\n\n\ncharlie\n\ndelta\n"],
    ["both added different lines in one place", "alpha\nA\n\nbravo\n\ncharlie\n\ndelta\n", "alpha\nB\n\nbravo\n\ncharlie\n\ndelta\n"]
  ])("gives up when %s", (_, mine, theirs) => {
    expect(mergeLines(base, mine, theirs)).toBeNull();
  });

  it("merges edits at both ends of a 2,000-line note within 50 ms", () => {
    const big = Array.from({ length: 2000 }, (_, i) => `Line ${i} of a long note with some words in it`).join("\n") + "\n";
    const at = (text: string, i: number, line: string) => text.split("\n").map((l, j) => (j === i ? line : l)).join("\n");
    const mine = at(at(big, 3, "mine near the top"), 1990, "mine near the end");
    const theirs = at(at(big, 1000, "theirs in the middle"), 1500, "theirs further on");
    const started = performance.now();
    const merged = mergeLines(big, mine, theirs);
    const took = performance.now() - started;
    expect(merged).toBe(at(at(mine, 1000, "theirs in the middle"), 1500, "theirs further on"));
    expect(took).toBeLessThan(50);
  });
});

describe("mergeWords", () => {
  const base = "One two three. Four five six. Seven eight nine.\n";
  it.each([
    ["one added a sentence before the text, the other after it", base, `Zero. ${base}`, "One two three. Four five six. Seven eight nine. Ten.\n", "Zero. One two three. Four five six. Seven eight nine. Ten.\n"],
    ["no line break ends the text", "One two.", "Zero. One two.", "One two. Three.", "Zero. One two. Three."],
    ["one unchanged word is between the edits", base, "One TWO three. Four five six. Seven eight nine.\n", "One two three. FOUR five six. Seven eight nine.\n", "One TWO three. FOUR five six. Seven eight nine.\n"],
    ["one deleted a sentence, the other changed another", base, "One two three. Seven eight nine.\n", "One two three. Four five six. Seven eight NINE.\n", "One two three. Seven eight NINE.\n"],
    ["one moved a sentence, the other changed one that stayed", base, "Four five six. One two three. Seven eight nine.\n", "One two three. Four five six. Seven eight NINE.\n", "Four five six. One two three. Seven eight NINE.\n"],
    ["other lines changed as well", `Intro\n\n${base}\nEnd\n`, `Intro A\n\nZero. ${base}\nEnd\nBye\n`, `Intro\n\n${base.trimEnd()} Ten.\n\nEnd\nBye\n`, `Intro A\n\nZero. ${base.trimEnd()} Ten.\n\nEnd\nBye\n`],
    ["one ticked a list item, the other added to it", "- [ ] Buy oat milk\n", "- [x] Buy oat milk\n", "- [ ] Buy oat milk today\n", "- [x] Buy oat milk today\n"],
    ["the line follows closed frontmatter and a closed fence", `---\na: 1\n---\n\`\`\`\nx\n\`\`\`\n${base}`, `---\na: 1\n---\n\`\`\`\nx\n\`\`\`\nZero. ${base}`, `---\na: 1\n---\n\`\`\`\nx\n\`\`\`\n${base.trimEnd()} Ten.\n`, `---\na: 1\n---\n\`\`\`\nx\n\`\`\`\nZero. ${base.trimEnd()} Ten.\n`]
  ])("merges when %s", (_, from, mine, theirs, merged) => {
    expect(mergeWords(from, mine, theirs)).toBe(merged);
    expect(mergeWords(from, theirs, mine)).toBe(merged);
  });

  it.each([
    ["both changed the same word", base, "One TWO three. Four five six. Seven eight nine.\n", "One 2 three. Four five six. Seven eight nine.\n"],
    ["they changed neighbouring words", base, "One TWO three. Four five six. Seven eight nine.\n", "One two THREE. Four five six. Seven eight nine.\n"],
    ["both added words in one place", base, "One two three. A. Four five six. Seven eight nine.\n", "One two three. B. Four five six. Seven eight nine.\n"],
    ["one added words at the edge of a sentence the other deleted", base, "One two three. Seven eight nine.\n", "One two three. Four five six. Extra. Seven eight nine.\n"],
    ["one changed a sentence the other moved", base, "Four five six. One two three. Seven eight nine.\n", "One 2 three. Four 5 six. Seven eight nine.\n"],
    ["both moved one sentence, to different places", base, "Four five six. One two three. Seven eight nine.\n", "Four five six. Seven eight nine. One two three.\n"],
    ["the paragraph is one word", "alpha\n", "alpha one\n", "two alpha\n"],
    ["both changed one link", "See [[Red Plan Notes]] now\n", "See [[Blue Plan Notes]] now\n", "See [[Red Plan Draft]] now\n"],
    ["one deleted the line", `Intro\n${base}End\n`, "Intro\nEnd\n", `Intro\nZero. ${base}End\n`],
    ["one split the line in two", base, "One two three.\nFour five six. Seven eight nine.\n", "One two three. Four five six. Seven eight nine. Ten.\n"],
    ["the line is code", "```\nlet a = b + c;\n```\n", "```\nlet x = b + c;\n```\n", "```\nlet a = b + d;\n```\n"],
    ["one side put the line in a code fence", `Intro\n\n${base}`, `\`\`\`\nIntro\n\nZero. ${base}`, `Intro\n\n${base.trimEnd()} Ten.\n`],
    ["the line is a table row", "| a b c | d e f |\n", "| A b c | d e f |\n", "| a b c | d e F |\n"],
    ["the line is frontmatter", "---\ntags: one two three four\n---\nText\n", "---\ntags: zero one two three four\n---\nText\n", "---\ntags: one two three four five\n---\nText\n"]
  ])("gives up when %s", (_, from, mine, theirs) => {
    expect(mergeWords(from, mine, theirs)).toBeNull();
    expect(mergeWords(from, theirs, mine)).toBeNull();
  });
});

async function twoDevices(pages: unknown[]) {
  const server = fakeServer();
  server.state.pages = pages;
  // The real server records a change for every page write; the fake does not.
  const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
    const res = await server.fetch(String(url), init);
    const path = new URL(String(url)).pathname.replace(/^\/api\/v1/, "");
    if (res.ok && (init?.method === "PATCH" || init?.method === "POST") && /^\/pages(\/[^/]+)?(\/archive)?$/.test(path)) {
      const page = (await res.clone().json()) as { id: string };
      server.change("Page", server.state.pages.find((p: { id: string }) => p.id === page.id));
    }
    return res;
  };
  const open = () => Store.open(memoryStorage(signedIn), { fetch, session: memoryStorage() });
  const ann = await open();
  await ann.refresh();
  await ann.loadPage("p1");
  const ben = await open();
  await ben.refresh();
  // An editor opens the note's body before anyone types in it.
  await ben.loadPage("p1");
  return { server, ann, ben };
}

const bodyOf = (server: ReturnType<typeof fakeServer>, id: string) => server.state.pages.find((p: { id: string }) => p.id === id);
const copies = (server: ReturnType<typeof fakeServer>) => server.state.pages.filter((p: { title: string | null }) => p.title?.endsWith("(conflict copy)"));

describe("two people saving one note", () => {
  const note = { id: "p1", title: "Plan", body: "alpha\n\nbravo\n\ncharlie\n", kind: "page", tags: [], links: [], updated_at: "2026-11-01T10:00:00Z" };

  it("keeps both people's lines in the note when they changed different lines", async () => {
    const { server, ann, ben } = await twoDevices([{ ...note }]);
    await ann.updatePage("p1", { body: "alpha ANN\n\nbravo\n\ncharlie\n" });
    await ben.updatePage("p1", { body: "alpha\n\nbravo\n\ncharlie BEN\n" });
    await ann.flush();
    await ben.flush();
    expect(bodyOf(server, "p1").body).toBe("alpha ANN\n\nbravo\n\ncharlie BEN\n");
    expect(copies(server)).toEqual([]);
    // The first to save gets the merged note on the next sync.
    await ann.sync();
    expect(ann.pages.get("p1")!.body).toBe("alpha ANN\n\nbravo\n\ncharlie BEN\n");
  });

  it("keeps both people's sentences when they added them to one paragraph", async () => {
    const { server, ann, ben } = await twoDevices([{ ...note, body: "We meet at noon.\n" }]);
    await ann.updatePage("p1", { body: "We meet at noon. Bring lunch.\n" });
    await ben.updatePage("p1", { body: "The plan changed. We meet at noon.\n" });
    await ann.flush();
    await ben.flush();
    expect(bodyOf(server, "p1").body).toBe("The plan changed. We meet at noon. Bring lunch.\n");
    expect(copies(server)).toEqual([]);
  });

  it("keeps the other person's version as a conflict copy when both changed the same words", async () => {
    const { server, ann, ben } = await twoDevices([{ ...note }]);
    await ann.updatePage("p1", { body: "alpha ANN\n\nbravo\n\ncharlie\n" });
    await ben.updatePage("p1", { body: "alpha BEN\n\nbravo\n\ncharlie\n" });
    await ann.flush();
    await ben.flush();
    expect(bodyOf(server, "p1").body).toBe("alpha BEN\n\nbravo\n\ncharlie\n");
    expect(copies(server).map((p: { title: string; body: string }) => [p.title, p.body])).toEqual([["Plan (conflict copy)", "alpha ANN\n\nbravo\n\ncharlie\n"]]);
  });

  it("keeps a body edit made while someone else renamed the note", async () => {
    const { server, ann, ben } = await twoDevices([{ ...note }]);
    await ann.updatePage("p1", { title: "Plan B" });
    await ben.updatePage("p1", { body: "alpha\n\nbravo BEN\n\ncharlie\n" });
    await ann.flush();
    await ben.flush();
    expect([bodyOf(server, "p1").title, bodyOf(server, "p1").body]).toEqual(["Plan B", "alpha\n\nbravo BEN\n\ncharlie\n"]);
    expect(copies(server)).toEqual([]);
  });

  it("keeps a body edit made while someone else archived the note", async () => {
    const { server, ann, ben } = await twoDevices([{ ...note }]);
    await ann.archivePage("p1");
    await ann.flush();
    await ben.updatePage("p1", { body: "alpha\n\nbravo BEN\n\ncharlie\n" });
    await ben.flush();
    expect(bodyOf(server, "p1").archived_at).toBeTruthy();
    expect(bodyOf(server, "p1").body).toBe("alpha\n\nbravo BEN\n\ncharlie\n");
    expect(copies(server)).toEqual([]);
  });

  it("merges an encrypted note on the device after opening it, and sends nothing plain", async () => {
    const server = fakeServer();
    const plain: string[] = [];
    const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
      if (typeof init?.body === "string" && init.body.includes("SECRET")) plain.push(String(url));
      const res = await server.fetch(String(url), init);
      const path = new URL(String(url)).pathname.replace(/^\/api\/v1/, "");
      if (res.ok && (init?.method === "PATCH" || init?.method === "POST") && /^\/pages(\/[^/]+)?$/.test(path)) {
        const page = (await res.clone().json()) as { id: string };
        server.change("Page", server.state.pages.find((p: { id: string }) => p.id === page.id));
      }
      return res;
    };
    const open = () => Store.open(memoryStorage(signedIn), { fetch, session: memoryStorage() });
    const ann = await open();
    await ann.refresh();
    const { id } = await encryptPages(server, ann, "SECRET one\n\nSECRET two\n\nSECRET three\n");
    // Another device that holds the notes' key.
    const trusted = async () => {
      const store = await open();
      const keys = keysFor(store);
      await keys.ready(true);
      await keys.trustApproval();
      await store.refresh();
      return store;
    };
    const ben = await trusted();
    for (const s of [ann, ben]) await s.loadPage(id);
    await ann.updatePage(id, { body: "SECRET one ANN\n\nSECRET two\n\nSECRET three\n" });
    await ben.updatePage(id, { body: "SECRET one\n\nSECRET two\n\nSECRET three BEN\n" });
    await ann.flush();
    await ben.flush();
    const reader = await trusted();
    const page = await reader.loadPage(id);
    expect(page.body).toBe("SECRET one ANN\n\nSECRET two\n\nSECRET three BEN\n");
    expect(server.state.pages.filter((p: { ciphertext?: string }) => !p.ciphertext).map((p: { id: string }) => p.id)).toEqual(["bob"]);
    expect(plain).toEqual([]);
  });
});
