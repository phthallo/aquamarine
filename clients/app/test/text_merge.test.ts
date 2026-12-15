// @vitest-environment jsdom
// Two people editing one note at once: lines each changed are merged into
// the note, and only lines both changed differently go to a conflict copy.
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { mergeLines } from "../src/text_merge";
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

  it("keeps the other person's version as a conflict copy when both changed the same line", async () => {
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
