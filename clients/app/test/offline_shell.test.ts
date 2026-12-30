import { describe, expect, it, vi } from "vitest";
import { forgetOfflinePages } from "../src/offline_shell";
import { precacheList } from "../src/sw/precache";
import { CACHE_PREFIX, asset, dropReplacedCaches, fillCache, keepPage, kindOf, page, takeOver, type Deps } from "../src/sw/strategy";

const ORIGIN = "https://aq.test";
const WS = "6f1c2a40-0000-4000-8000-000000000001";

// Cache and CacheStorage as far as the worker uses them, keyed by URL.
class FakeCache {
  entries = new Map<string, Response>();
  async match(key: string | Request) { return this.entries.get(typeof key === "string" ? key : key.url)?.clone(); }
  async put(key: string, response: Response) { this.entries.set(key, response); }
  async delete(key: string) { return this.entries.delete(key); }
  async addAll(keys: string[]) { for (const key of keys) this.entries.set(key, new Response("code")); }
}
class FakeStorage {
  caches = new Map<string, FakeCache>();
  async keys() { return [...this.caches.keys()]; }
  async delete(name: string) { return this.caches.delete(name); }
  async has(name: string) { return this.caches.has(name); }
  async open(name: string) {
    if (!this.caches.has(name)) this.caches.set(name, new FakeCache());
    return this.caches.get(name)!;
  }
  async match(key: string, { cacheName }: { cacheName: string }) { return this.caches.get(cacheName)?.match(key); }
}

const html = (body: string) => new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
const navigate = (path: string) => new Request(`${ORIGIN}${path}`);
function deps(network: (r: Request) => Promise<Response>) {
  const cache = new FakeCache();
  const fetch = vi.fn(network);
  return { cache, fetch, deps: { cache: async () => cache as unknown as Cache, fetch } satisfies Deps };
}

describe("precache list", () => {
  it("keeps the entry and every chunk it loads now or later, with their CSS and files, but not pdf.js or the other pages", () => {
    const manifest = {
      "index.html": { file: "assets/index-a.js", imports: ["_shared-b.js"], dynamicImports: ["src/screens/rich_editor.tsx", "src/pdf/load.ts"], css: ["assets/index-a.css"] },
      "_shared-b.js": { file: "assets/shared-b.js", imports: ["index.html"] },
      "src/screens/rich_editor.tsx": { file: "assets/rich_editor-c.js", imports: ["_shared-b.js"], dynamicImports: ["src/wasm.ts"], css: ["assets/rich_editor-c.css"] },
      "src/wasm.ts": { file: "assets/wasm-d.js", assets: ["assets/aquamarine_wasm_bg-e.wasm"] },
      // pdf.js and its worker are kept the first time a PDF opens instead.
      "src/pdf/load.ts": { file: "assets/load-g.js", dynamicImports: ["node_modules/pdfjs-dist/legacy/build/pdf.min.mjs"], assets: ["assets/pdf.worker.min-h.mjs"] },
      "node_modules/pdfjs-dist/legacy/build/pdf.min.mjs": { file: "assets/pdf.min-i.js" },
      "site.html": { file: "assets/site-f.js", imports: ["_shared-b.js"], css: ["assets/site-f.css"] },
      "src/sw/sw.ts": { file: "sw.js" }
    };
    expect(precacheList(manifest)).toEqual([
      "assets/aquamarine_wasm_bg-e.wasm", "assets/index-a.css", "assets/index-a.js", "assets/load-g.js", "assets/rich_editor-c.css",
      "assets/rich_editor-c.js", "assets/shared-b.js", "assets/wasm-d.js"
    ]);
  });

  it("fails the build when the manifest has no app entry", () => {
    expect(() => precacheList({ "site.html": { file: "assets/site-f.js" } })).toThrow(/index\.html/);
  });
});

describe("service worker routing", () => {
  it.each([
    ["GET", "navigate", `/${WS}/app`, "page"],
    ["GET", "navigate", `/${WS}/app/`, "page"],
    ["GET", "navigate", `/${WS}/app/page/x`, "page"],
    ["GET", "cors", "/client/assets/index-a.js", "asset"],
    ["GET", "cors", "/client/assets/aquamarine_wasm_bg-e.wasm", "asset"],
    ["GET", "cors", "/api/v1/me", null],
    ["GET", "cors", `/api/v1/pages?account=${WS}`, null],
    ["POST", "cors", "/client/assets/index-a.js", null],
    ["GET", "navigate", "/accounts", null],
    ["GET", "navigate", "/", null],
    ["GET", "cors", "/client/sw.js", null],
    ["GET", "cors", "/client/version.json", null],
    ["GET", "cors", `/${WS}/app`, null]
  ] as const)("%s %s %s is %s", (method, mode, path, kind) => {
    expect(kindOf({ method, mode, url: `${ORIGIN}${path}` }, ORIGIN)).toBe(kind);
  });

  it("leaves other origins alone", () => {
    expect(kindOf({ method: "GET", mode: "cors", url: "https://cdn.test/client/assets/a.js" }, ORIGIN)).toBeNull();
  });
});

describe("the app page", () => {
  it("is fetched first and kept, and opens every deep link of that workspace offline", async () => {
    let online = true;
    const t = deps(async () => { if (!online) throw new TypeError("Failed to fetch"); return html("fresh"); });
    expect(await (await page(navigate(`/${WS}/app`), t.deps)).text()).toBe("fresh");
    online = false;
    expect(await (await page(navigate(`/${WS}/app/page/x`), t.deps)).text()).toBe("fresh");
    await expect(page(navigate("/other-workspace/app"), t.deps)).rejects.toThrow("Failed to fetch");
  });

  it("serves the kept copy when the server errors, and drops it once the server sends the browser elsewhere", async () => {
    const answers = [html("v1"), new Response("Bad gateway", { status: 502 }), new Response(null, { status: 302, headers: { location: "/session/new" } })];
    const t = deps(async () => answers.shift()!);
    await page(navigate(`/${WS}/app`), t.deps);
    expect(await (await page(navigate(`/${WS}/app`), t.deps)).text()).toBe("v1");
    // Signed out: the browser's own navigation (redirect "manual") gets the
    // redirect back unfollowed, so it goes to the sign-in page itself.
    const signedOut = new Request(`${ORIGIN}/${WS}/app`, { redirect: "manual" });
    const answer = await page(signedOut, t.deps);
    expect([answer.status, answer.headers.get("location")]).toEqual([302, "/session/new"]);
    expect(t.fetch.mock.calls[2][0].redirect).toBe("manual");
    expect(t.cache.entries.size).toBe(0);
  });

  it("opens when its copy can't be stored", async () => {
    const t = deps(async () => html("fresh"));
    t.cache.put = async () => { throw new DOMException("full", "QuotaExceededError"); };
    expect(await (await page(navigate(`/${WS}/app`), t.deps)).text()).toBe("fresh");
  });

  it("never keeps a page that is not the app's HTML", async () => {
    const t = deps(async () => new Response("The client is not built.", { status: 200, headers: { "content-type": "text/plain" } }));
    await page(navigate(`/${WS}/app`), t.deps);
    expect(t.cache.entries.size).toBe(0);
  });
});

describe("the page that was open before the first worker", () => {
  it("is kept, and never a sign-in page or an error", async () => {
    const t = deps(async () => html("fresh"));
    await keepPage(`/${WS}/app/page/x`, ORIGIN, t.deps);
    expect([...t.cache.entries.keys()]).toEqual([`${ORIGIN}/${WS}/app`]);
    for (const answer of [new Response(null, { status: 302, headers: { location: "/session/new" } }), new Response("down", { status: 502, headers: { "content-type": "text/html" } })]) {
      const other = deps(async () => answer);
      await keepPage(`/${WS}/app`, ORIGIN, other.deps);
      expect(other.cache.entries.size).toBe(0);
    }
  });

  it("is not kept when the person signs out while it is being stored", async () => {
    // At the fetch, and at each step of the store.
    for (let late = 0; late < 6; late++) {
      const storage = new FakeStorage();
      const cache = await storage.open(`${CACHE_PREFIX}a`);
      const request = (url: string) => new Request(url);
      Object.assign(storage.caches.get(`${CACHE_PREFIX}a`)!, { keys: async () => [...cache.entries.keys()].map(request), delete: async (key: string | Request) => cache.entries.delete(typeof key === "string" ? key : key.url) });
      vi.stubGlobal("caches", storage);
      let signedOut: Promise<void> | undefined;
      const fetch = async () => {
        signedOut = (async () => {
          for (let i = 0; i < late; i++) await Promise.resolve();
          await forgetOfflinePages();
        })();
        return html("with a token");
      };
      await keepPage(`/${WS}/app`, ORIGIN, { cache: async () => cache as unknown as Cache, fetch });
      await signedOut;
      expect([...cache.entries.keys()], `${late}`).toEqual([]);
    }
    vi.unstubAllGlobals();
  });
});

describe("hashed files", () => {
  const request = () => new Request(`${ORIGIN}/client/assets/late-g.js`);

  it("come from the cache once kept, and a failed fetch is not kept", async () => {
    const answers = [new Response("missing", { status: 404 }), new Response("code", { status: 200 })];
    const t = deps(async () => answers.shift()!);
    const kept: Promise<unknown>[] = [];
    const load = () => asset(request(), t.deps, (p) => kept.push(p));
    expect((await load()).status).toBe(404);
    expect(await (await load()).text()).toBe("code");
    await Promise.all(kept);
    expect(await (await load()).text()).toBe("code");
    expect(t.fetch).toHaveBeenCalledTimes(2);
  });

  it("reach the page before their copy is stored", async () => {
    const t = deps(async () => new Response("code", { status: 200 }));
    let stored!: () => void;
    const disk = new Promise<void>((resolve) => { stored = resolve; });
    const put = t.cache.put.bind(t.cache);
    t.cache.put = async (key, response) => { await disk; await put(key, response); };
    const kept: Promise<unknown>[] = [];
    const answer = asset(request(), t.deps, (p) => kept.push(p)).then((r) => r.text());
    const first = await Promise.race([answer, new Promise((resolve) => setTimeout(resolve, 100, "still waiting"))]);
    expect(first).toBe("code");
    expect(t.cache.entries.size).toBe(0);
    stored();
    await Promise.all(kept);
    expect(t.cache.entries.size).toBe(1);
  });

  it("load when their copy can't be stored", async () => {
    const t = deps(async () => new Response("code", { status: 200 }));
    t.cache.put = async () => { throw new DOMException("full", "QuotaExceededError"); };
    const kept: Promise<unknown>[] = [];
    expect(await (await asset(request(), t.deps, (p) => kept.push(p))).text()).toBe("code");
    await expect(Promise.all(kept)).resolves.toBeDefined();
  });
});

describe("the caches of several builds", () => {
  const name = (build: string) => `${CACHE_PREFIX}${build}`;
  const settled = { installing: null, active: { state: "activated" } as ServiceWorker };
  // `unmarked` is the active cache of a build from before caches had marks.
  async function builds(...installed: string[]) {
    const fake = new FakeStorage();
    fake.caches.set("someone-else", new FakeCache());
    fake.caches.set(name("unmarked"), new FakeCache());
    const storage = fake as unknown as CacheStorage;
    const install = (build: string) => fillCache(storage, name(build), [`${ORIGIN}/client/assets/${build}.js`]);
    for (const build of installed) await install(build);
    const left = async () => (await fake.keys()).filter((n) => n.startsWith(CACHE_PREFIX)).map((n) => n.slice(CACHE_PREFIX.length));
    return { fake, storage, install, left, drop: (own: string, workers: Parameters<typeof dropReplacedCaches>[2] = settled) => dropReplacedCaches(storage, name(own), workers) };
  }

  it("leaves only this build's once it takes over, and anyone else's", async () => {
    const t = await builds("a", "b");
    await takeOver(t.storage, name("b"));
    expect(await t.fake.keys()).toEqual(["someone-else", name("b")]);
  });

  it("loses those of replaced waiting workers, and keeps the active and the waiting one's", async () => {
    const t = await builds("a", "b", "c");
    await t.drop("c");
    expect(await t.left()).toEqual(["unmarked", "c"]);
    await takeOver(t.storage, name("c"));
    await t.install("d");
    await t.install("e");
    await t.drop("e");
    expect(await t.left()).toEqual(["c", "e"]);
  });

  it("keeps the active one when a rollback installs its build again and is itself replaced", async () => {
    const t = await builds("a");
    await takeOver(t.storage, name("a"));
    await t.install("b");
    await t.install("a");
    await t.install("c");
    await t.drop("c");
    expect(await t.left()).toEqual(["a", "c"]);
  });

  it.each([
    ["another worker is installing", { ...settled, installing: {} as ServiceWorker }],
    ["the active worker is still taking over", { installing: null, active: { state: "activating" } as ServiceWorker }],
    ["the active worker is unknown", { installing: null, active: null }]
  ])("all stay while %s", async (_, workers) => {
    const t = await builds("a", "b");
    await t.drop("b", workers);
    expect(await t.left()).toEqual(["unmarked", "a", "b"]);
  });

  it("all stay when the worker asked to remove them has taken over since", async () => {
    const t = await builds("a");
    await takeOver(t.storage, name("a"));
    await t.install("b");
    await t.drop("a");
    expect(await t.left()).toEqual(["a", "b"]);
  });
});
