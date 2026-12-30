import { describe, expect, it, vi } from "vitest";
import { anchorOf, findAnchor } from "../src/pdf/anchor";

// The Highlights extension is running; the collection keys are the
// workspace's, with notes encrypted.
const { keys, host } = vi.hoisted(() => ({
  keys: { encrypted: vi.fn(), moveToNewKey: vi.fn(), ready: vi.fn(async () => {}), registered: vi.fn(() => true) },
  host: { running: new Map([["highlights", {}]]), ensureOfficial: vi.fn(), createRecord: vi.fn(async () => "h1"), arriving: () => false, canReconnect: () => false, collectionRecords: vi.fn() }
}));
vi.mock("../src/collection_keys", () => ({ CORE: "aquamarine", keysFor: () => keys }));
vi.mock("../src/extensions/hosts", () => ({ hostFor: () => host }));
const { addHighlight, allHighlights, HighlightError, listHighlights } = await import("../src/pdf/highlights");

describe("highlight anchors", () => {
  // "cat sat on the" is there twice; the highlight is the second one.
  const v1 = "Introduction. The cat sat on the mat. Later the cat sat on the sofa. The end.";
  const second = v1.lastIndexOf("cat sat on the");
  const anchor = anchorOf(v1, second, second + "cat sat on the".length);

  it.each([
    ["the same text", v1],
    ["text added before it", `Preface added in version two.\n${v1}`],
    ["its line breaks and spacing changed", v1.replace("Later the cat sat", "Later the\n  cat   sat")]
  ])("finds the highlighted passage again in %s, not the earlier repeat", (_, next) => {
    const found = findAnchor(next, anchor)!;
    expect(next.slice(found.start, found.end).replace(/\s+/g, " ")).toBe("cat sat on the");
    expect(next.slice(found.end)).toMatch(/^ sofa/);
  });

  it("finds nothing when the passage is gone from the new version", () => {
    expect(findAnchor("A different document entirely.", anchor)).toBeNull();
  });
});

describe("adding a highlight", () => {
  const data = { file: "f", page: 1, quote: "secret passage", prefix: "", suffix: "", rects: [[0.1, 0.1, 0.5, 0.02]] as [number, number, number, number][] };

  it("never sends a highlight of an encrypted workspace when its collection can't be encrypted", async () => {
    keys.encrypted.mockImplementation((ext: string) => ext === "aquamarine");
    keys.moveToNewKey.mockResolvedValue(undefined);
    await expect(addHighlight({} as never, data)).rejects.toBeInstanceOf(HighlightError);
    expect(host.createRecord).not.toHaveBeenCalled();
  });

  it("writes it once the collection is encrypted", async () => {
    let sealed = false;
    keys.encrypted.mockImplementation((ext: string) => ext === "aquamarine" || sealed);
    keys.moveToNewKey.mockImplementation(async () => { sealed = true; });
    expect((await addHighlight({} as never, data)).id).toBe("h1");
    expect(host.createRecord).toHaveBeenCalledTimes(1);
  });
});

describe("reading a file's highlights", () => {
  it("turns the extension on for a person who had turned it off, as no list has its switch", async () => {
    host.running.clear();
    host.ensureOfficial.mockImplementation(async () => { host.running.set("highlights", {}); });
    host.collectionRecords.mockResolvedValue([{ id: "h1", data: { file: "f", page: 1, quote: "kept", rects: [[0, 0, 1, 1]] } }]);
    expect((await listHighlights({} as never, "f")).map((h) => h.quote)).toEqual(["kept"]);
  });

  it("finds none for a member who can't turn the extension on, where nobody has used it", async () => {
    host.running.clear();
    host.ensureOfficial.mockReset();
    keys.registered.mockReturnValueOnce(false);
    expect(await allHighlights({ manager: false } as never)).toEqual([]);
    expect(host.ensureOfficial).not.toHaveBeenCalled();
  });
});
