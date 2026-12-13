// @vitest-environment jsdom
// The community People extension's list, run by the real host against the
// fake server.
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { Store } from "../../src/store";
import { fakeServer, memoryStorage } from "../fake_server.js";
import { ExtensionHost } from "../../src/extensions/host";
import { inlineSandbox } from "../../src/extensions/sandbox";

vi.mock("../../src/platform.js", () => ({ openExternal: vi.fn(), localFs: () => null, inTauri: () => false }));

const COMMUNITY = resolve(fileURLToPath(import.meta.url), "../../../../../community");
const settle = () => new Promise((r) => setTimeout(r, 0));

function communityFetch(url: string) {
  const path = new URL(url).pathname.replace(/^\/extensions\//, "");
  try {
    return Promise.resolve(new Response(readFileSync(resolve(COMMUNITY, path), "utf8"), { status: 200 }));
  } catch {
    return Promise.resolve(new Response("not here", { status: 404 }));
  }
}

afterEach(() => vi.useRealTimers());

async function people(list: Record<string, unknown>[]) {
  const server = fakeServer({});
  for (const data of list) server.state.records.push({ id: crypto.randomUUID(), extension_id: "people", collection: "people", data, tags: [] });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
  await host.load();
  await host.install((await host.index()).find((e) => e.id === "people")!);
  await host.enable("people");
  await settle();
  const el = document.createElement("div");
  el.innerHTML = await host.renderView("people", "people", "");
  return el;
}

describe("People list", () => {
  it("leaves out search below ten people and shows one fact per person", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T09:00:00"));
    const few = await people([{ name: "Sam", birthday: "1990-11-07" }, { name: "Ana", job: "Nurse" }]);
    expect(few.querySelector('input[type="search"], [placeholder="Search people"]')).toBeNull();
    const everyone = [...few.querySelectorAll("section")].find((s) => s.querySelector("h2")?.textContent?.startsWith("Everyone"))!;
    const lines = [...everyone.querySelectorAll(".ext-person")].map((b) => b.querySelector(".muted")?.textContent ?? "");
    expect(lines).toEqual(["Nurse", "Birthday in 4 days"]);

    const many = await people(Array.from({ length: 10 }, (_, i) => ({ name: `Person ${i}` })));
    expect(many.querySelector('[placeholder="Search people"]')).not.toBeNull();
  });
});
