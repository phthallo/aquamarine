// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { Store } from "../src/store";
import { ExtensionHost } from "../src/extensions/host";
import { inlineSandbox } from "../src/extensions/sandbox";
import { takeMerges } from "../src/kept";
import { passOn } from "../src/late_changes";
import { fakeServer, memoryStorage } from "./fake_server.js";

const [HIDDEN, KEPT] = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
const text = (maxLength: number) => ({ type: "string", maxLength });
const manifest = {
  id: "probe", name: "Probe", version: "1.0.0", minAppVersion: "0.1.0", main: "main.js", scopes: ["read:extensions:probe", "write:extensions:probe"],
  collections: { probe: { schema: { type: "object", properties: { name: text(120), job: text(120), notes: text(20000), photo: text(200) } } } }
};

// The extension with one record merged into the other.
async function merged(hidden: Record<string, unknown>, kept: Record<string, unknown>) {
  const row = (id: string, data: Record<string, unknown>) => ({ id, extension_id: "probe", collection: "probe", data, created_at: "", updated_at: "2026-12-01T00:00:00Z" });
  const server = fakeServer({ records: [row(HIDDEN, hidden), row(KEPT, kept)] });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch as typeof fetch });
  await store.refresh();
  const files = (url: string) => Promise.resolve(new Response(url.endsWith("manifest.json") ? JSON.stringify(manifest) : url.endsWith("index.json") ? JSON.stringify([{ id: "probe", name: "Probe", url: "probe/" }]) : ""));
  const host = new ExtensionHost(store, { fetch: files as typeof fetch, sandbox: inlineSandbox });
  await host.load();
  await host.install((await host.index())[0]);
  await host.enable("probe");
  takeMerges(JSON.stringify([[HIDDEN, KEPT]]));
  return { server, store, host, data: (id: string) => server.state.records.find((r) => r.id === id)!.data };
}

afterEach(() => { takeMerges(null); document.body.replaceChildren(); });

it("keeps the notes typed offline in a record that was merged meanwhile, and says every value that stayed out", async () => {
  const { store, data } = await merged({ name: "Ana B", notes: "Likes tea." }, { name: "Ana Bell", job: "Baker", notes: "Owes me a book." });
  const typed = { notes: "Likes tea.\nMoving to Oslo in May.", job: "Head of the evening class" };
  await passOn(store, { kind: "ext_record", ext: "probe", collection: "probe", record: HIDDEN, op: "update", body: { data: typed } }, KEPT);
  expect(data(KEPT)).toMatchObject({ job: "Baker" });
  expect(data(KEPT).notes).toContain("Moving to Oslo in May.");
  expect(data(KEPT).notes).toContain("Owes me a book.");
  expect(document.body.textContent).toContain("Not changed there: job (Head of the evening class).");
});

it("keeps a file that a merged record still has, for Undo", async () => {
  const { server, host } = await merged({ name: "Ana B" }, { name: "Ana Bell" });
  const put = () => host.call("probe", "files.put", ["data:image/png;base64,iVBORw0KGgo="]) as Promise<string>;
  const [shared, own] = [await put(), await put()];
  server.state.records.find((r) => r.id === HIDDEN)!.data.photo = shared;
  await host.call("probe", "files.delete", [shared]);
  expect(server.state.files).toHaveLength(2);
  await host.call("probe", "files.delete", [own]);
  expect(server.state.files.map((f) => shared.includes(f.id))).toEqual([true]);
});
