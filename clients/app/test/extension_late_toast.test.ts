// @vitest-environment jsdom
// `views.toast`: a toast for work that a command didn't wait for.
import { expect, it, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { ExtensionHost } from "../src/extensions/host";
import { inlineSandbox } from "../src/extensions/sandbox";

vi.mock("../src/platform.js", () => ({ openExternal: vi.fn(), localFs: () => null, inTauri: () => false, clientKind: () => "web" }));

const MANIFEST = { id: "probe", name: "Probe", version: "1.0.0", minAppVersion: "0.1.0", main: "main.js", scopes: [] };
const CODE = `
  const toast = (text) => aquamarine.views.toast({ text });
  toast("At start");
  aquamarine.commands.register({ id: "go", name: "Go", run: () => { setTimeout(() => { toast("Saved 3 files"); toast("Buy more"); }, 5); } });
  aquamarine.commands.register({ id: "slow", name: "Slow", run: () => { setTimeout(() => toast("Much later"), 100); } });
`;

it("shows one toast with the extension's name after a command, and none much later or that no command led to", async () => {
  const server = fakeServer({});
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const fetchFn = ((url: string) => Promise.resolve(new Response(url.endsWith("manifest.json") ? JSON.stringify(MANIFEST) : url.endsWith("index.json") ? JSON.stringify([{ id: "probe", name: "Probe", url: "probe/" }]) : CODE))) as typeof fetch;
  const host = new ExtensionHost(store, { fetch: fetchFn, sandbox: inlineSandbox });
  await host.load();
  await host.install((await host.index())[0]);
  await host.enable("probe");
  await vi.waitFor(() => expect(host.running.get("probe")?.commands.size).toBe(2));
  const shown = () => document.getElementById("note")?.textContent ?? "";
  expect(shown()).not.toContain("At start");

  await host.runCommand("probe", "go");
  await vi.waitFor(() => expect(shown()).toContain("Probe: Saved 3 files"));
  await new Promise((done) => { setTimeout(done, 20); });
  expect(shown()).toContain("Saved 3 files");
  expect(shown()).not.toContain("Buy more");

  host.errors.delete("probe");
  await host.runCommand("probe", "slow");
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60_000);
  try {
    await vi.waitFor(() => expect(host.errors.get("probe")).toContain("within five minutes"));
    expect(shown()).not.toContain("Much later");
  } finally {
    now.mockRestore();
    store.stop();
  }
});
