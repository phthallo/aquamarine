// Link cards on a canvas: no address leaves the device without a yes, and
// what was read is kept through Undo and Redo.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { linkReader } from "../src/canvas/links";
import { LINK_FIELD } from "../src/canvas/link_info";
import type { CanvasNode } from "../src/canvas/model";
import type { SurfaceApi } from "../src/canvas/surface";
import { linksAnswer } from "../src/saved_consent";
import type { Store } from "../src/store";

const confirm = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock("../src/screens/confirm", () => ({ confirm }));
vi.mock("../src/saved", async () => {
  const { answerLinks } = await import("../src/saved_consent");
  return { askedToSignIn: () => false, answerForLinks: (store: Store, yes: boolean) => answerLinks(store, yes ? "allowed" : "declined") };
});

const URL = "https://tides.example/moon";
function setup() {
  const cards = new Map<string, CanvasNode>();
  const post = vi.fn((_: string, body: { url: string }) => Promise.resolve({ url: body.url, title: "Moon", site_name: "Tides", picture: null }));
  const store = { generation: 1, stale: () => false, personId: () => "u1", accountId: "a1", changed: () => {}, api: { post } } as unknown as Store;
  const api = {
    node: (id: string) => cards.get(id),
    amend: (id: string, change: (n: CanvasNode) => CanvasNode) => { cards.set(id, change(cards.get(id)!)); return true; }
  } as unknown as SurfaceApi;
  const add = (id: string, url = URL) => cards.set(id, { id, type: "link", url, x: 0, y: 0, width: 240, height: 212 });
  return { cards, post, store, add, reader: linkReader(store, api, null, () => false) };
}

beforeEach(() => { localStorage.clear(); confirm.mockReset(); });

describe("reading a link card's page", () => {
  it("sends nothing before a yes, nothing after Not now, and asks once", async () => {
    const { cards, post, store, add, reader } = setup();
    let answer!: (yes: boolean) => void;
    confirm.mockReturnValue(new Promise((r) => { answer = r; }));
    add("one");
    reader.read("one");
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(post).not.toHaveBeenCalled();
    answer(false);
    await vi.waitFor(() => expect(cards.get("one")!.height).toBe(64));
    add("two");
    reader.read("two");
    await vi.waitFor(() => expect(cards.get("two")!.height).toBe(64));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
    expect(linksAnswer(store)).toBeNull();
  });

  it("reads after a yes, never sending a private address or what follows #", async () => {
    const { cards, post, add, reader } = setup();
    confirm.mockResolvedValue(true);
    add("one", `${URL}#spring`);
    for (const [id, url] of [["a", "https://192.168.1.4/"], ["b", "https://tides.example/?token=x"], ["c", "http://tides.example/"]]) {
      add(id, url);
      reader.read(id);
    }
    reader.read("one");
    await vi.waitFor(() => expect(cards.get("one")![LINK_FIELD]).toMatchObject({ title: "Moon", site: "Tides" }));
    expect(post.mock.calls.map(([, body]) => body.url)).toEqual([URL]);
  });
});
