// @vitest-environment jsdom
// The community Organisations and places extension, run by the real host
// against the fake server: saving with people and "part of" links, the
// page's facts, and deleting with Undo.
import { describe, it, expect, vi } from "vitest";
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

function communityFetch(url: string) {
  const path = new URL(url).pathname.replace(/^\/extensions\//, "");
  try {
    return Promise.resolve(new Response(readFileSync(resolve(COMMUNITY, path), "utf8"), { status: 200 }));
  } catch {
    return Promise.resolve(new Response("not here", { status: 404 }));
  }
}

async function entities() {
  const server = fakeServer({});
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
  await host.load();
  await host.install((await host.index()).find((e) => e.id === "entities")!);
  await host.enable("entities");
  await settle();
  const records = () => server.state.records.filter((r: any) => r.extension_id === "entities");
  const act = (name: string, data: Record<string, unknown>, path = "") => host.viewAction("entities", "entities", name, data, path);
  return { server, host, records, act, data: (id: string) => records().find((r: any) => r.id === id)!.data };
}

describe("organisations and places extension", () => {
  it("claims & and entity: for its records", async () => {
    const s = await entities();
    expect(s.host.references().map((r) => [r.prefix, r.keyword, r.extensionId])).toContainEqual(["&", "entity", "entities"]);
  });

  it("saves an organisation and a place that is part of it, with the people there", async () => {
    const s = await entities();
    const made = await s.act("save", { "f.kind": "organisation", "f.name": " Riverside High ", "f.category": "school", "f.website": "riverside.example", "f.people": "people/p1,aquamarine/note-x,people/p2" }, "new");
    const org = made.path as string;
    expect(s.data(org)).toEqual({ name: "Riverside High", kind: "organisation", category: "school", website: "https://riverside.example", people: ["people/p1", "people/p2"] });

    const place = (await s.act("save", { "f.kind": "place", "f.name": "Gym hall", "f.part_of": `entities/${org}`, "f.address": "2 Mill Lane" }, "new")).path as string;
    expect(s.data(place)).toMatchObject({ kind: "place", part_of: `entities/${org}`, address: "2 Mill Lane" });

    // One form for both kinds, which an edit opens on the saved one.
    const kind = async (path: string) => { const el = document.createElement("div"); el.innerHTML = await s.host.renderView("entities", "entities", path); return el.querySelector<HTMLSelectElement>("[name='f.kind']")!.value; };
    expect([await kind("new"), await kind(`${org}/edit`)]).toEqual(["place", "organisation"]);
    // Choosing a kind names the form after it, keeps what was typed and saves nothing.
    await s.act("save", { op: "kind", "f.kind": "organisation", "f.name": "Harbour Clinic" }, "new");
    const form = document.createElement("div");
    form.innerHTML = await s.host.renderView("entities", "entities", "new");
    expect([form.querySelector("h1")!.textContent, form.querySelector<HTMLInputElement>("[name='f.name']")!.value, s.records().length]).toEqual(["New organisation", "Harbour Clinic", 2]);
    // A list row says how to reach each: the address first, then the website.
    const list = document.createElement("div");
    list.innerHTML = await s.host.renderView("entities", "entities", "");
    expect([...list.querySelectorAll(".ext-aside")].map((e) => e.textContent)).toEqual(["2 Mill Lane", "riverside.example"]);
    // In a narrow pane that line is under the name, so the name has the whole width.
    for (const size of ["compact", "medium"] as const) {
      list.innerHTML = await s.host.renderView("entities", "entities", "", size);
      expect([...list.querySelectorAll(".ext-item")].map((e) => e.textContent)).toEqual(["Gym hallPlace2 Mill Lane", "Riverside HighOrganisationriverside.example"]);
    }

    // A place can't be part of itself, and emptied fields are removed.
    await s.act("save", { "f.kind": "place", "f.name": "Gym hall", "f.part_of": `entities/${place}`, "f.address": "" }, `${place}/edit`);
    expect(s.data(place)).toEqual({ name: "Gym hall", kind: "place" });

    const refused = await s.act("save", { "f.kind": "place", "f.name": "", "f.email": "nope" }, "new");
    expect(refused.path).toBe("new");
    const div = document.createElement("div");
    div.innerHTML = await s.host.renderView("entities", "entities", "new");
    expect([...div.querySelectorAll(".field-error, [role=alert]")].map((e) => e.textContent)).toEqual(["Give it a name.", "Write an email address such as name@example.com."]);
  });

  it("shows how to reach it and deletes with Undo", async () => {
    const s = await entities();
    const id = crypto.randomUUID();
    s.server.state.records.push({ id, extension_id: "entities", collection: "entities", data: { name: "Bean There", kind: "place", category: "café", website: "https://www.bean.example/", phone: "+44 20 7946 0000" }, tags: [] });
    const div = document.createElement("div");
    div.innerHTML = await s.host.renderView("entities", "entities", id);
    const facts = [...div.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling!.textContent]);
    expect(facts).toEqual([["Website", "bean.example"], ["Phone", "+44 20 7946 0000"]]);
    expect(div.querySelector<HTMLElement>("[data-url^='tel:']")!.dataset.url).toBe("tel:+442079460000");

    const outcome = await s.act("delete", { value: id }, id);
    expect(s.records()).toHaveLength(0);
    const undo = (outcome.toast as { undo: { action: string; value: string } }).undo;
    await s.act(undo.action, { value: undo.value });
    expect(s.records().map((r: any) => r.id)).toEqual([id]);
  });
});
