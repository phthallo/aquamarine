import { afterEach, describe, expect, it, vi } from "vitest";
import { DemoBackend, NOT_IN_DEMO } from "../src/demo/backend";
import { FIXTURES } from "../src/demo/fixtures";
import { prefixedStorage } from "../src/demo/storage";

const API = "http://localhost/demo/api/v1";

function call(backend: DemoBackend, method: string, path: string, body?: unknown) {
  return backend.fetch(`${API}${path}`, { method, body: body === undefined ? null : JSON.stringify(body), headers: { "content-type": "application/json" } });
}

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("the demo", () => {
  it("leaves a signed-in session's storage alone, start over included", async () => {
    localStorage.setItem("server", "https://example.test");
    localStorage.setItem("token", "real-token");
    localStorage.setItem("account", "real-account");
    const before = { ...localStorage };
    const demo = prefixedStorage(localStorage);
    const backend = new DemoBackend(demo);
    await call(backend, "POST", "/tasks", { title: "Pack the extension leads" });
    demo.setItem("token", "demo");
    demo.clear();
    expect({ ...localStorage }).toEqual(before);
  });

  it("sends nothing over the network and refuses writes it doesn't know", async () => {
    const network = vi.spyOn(globalThis, "fetch");
    const backend = new DemoBackend(prefixedStorage(localStorage));
    const refused = await call(backend, "POST", "/ai/providers", { name: "x", base_url: "https://example.test/v1" });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: NOT_IN_DEMO });
    expect((await call(backend, "GET", "/integrations")).status).toBe(404);
    expect(network).not.toHaveBeenCalled();
  });

  // Weekday and week references cross a week, month or year end on some days.
  it.each(["2026-12-14", "2026-12-20", "2026-12-31", "2027-02-28", "2027-06-07"])("answers every scripted question in full on %s", (day) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${day}T09:00:00`) });
    try {
      for (const fixture of FIXTURES) {
        const backend = new DemoBackend(prefixedStorage(localStorage));
        expect(backend.play(fixture).map((a) => a.summary)).toHaveLength(fixture.actions.length);
        localStorage.clear();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies a proposal through the change feed and undoes it", async () => {
    const backend = new DemoBackend(prefixedStorage(localStorage));
    const plan = FIXTURES.find((f) => f.id === "plan-hackathon-week")!;
    const change = backend.play(plan).find((a) => a.tool === "tasks_update")!;
    const taskId = String(change.arguments.id);
    const original = await (await call(backend, "GET", `/tasks/${taskId}`)).json();
    const { cursor } = await (await call(backend, "GET", "/changes?since=0")).json();

    expect(await (await call(backend, "POST", `/ai/actions/${change.id}/apply`)).json()).toMatchObject({ status: "applied" });
    const feed = await (await call(backend, "GET", `/changes?since=${cursor}`)).json();
    expect(feed.changes.map((c: any) => [c.record_id, c.record?.scheduled_at])).toEqual([[taskId, change.arguments.scheduled_at]]);
    expect((await call(backend, "POST", `/ai/actions/${change.id}/apply`)).status).toBe(409);

    await call(backend, "POST", `/ai/actions/${change.id}/undo`);
    const restored = await (await call(backend, "GET", `/tasks/${taskId}`)).json();
    expect(restored.scheduled_at).toBe(original.scheduled_at);
    expect(new DemoBackend(prefixedStorage(localStorage)).state.tasks.find((t) => t.id === taskId)?.scheduled_at).toBe(original.scheduled_at);
  });

  it("counts only changes to the person's records towards the sign-up offer", async () => {
    const backend = new DemoBackend(prefixedStorage(localStorage));
    await call(backend, "PATCH", "/me", { preferences: { theme: "dark" } });
    expect(backend.writes).toBe(0);
    await call(backend, "POST", "/tasks", { title: "Print name badges" });
    await call(backend, "POST", "/pages", { title: "Sponsor thank-yous", body: "" });
    expect(backend.writes).toBe(2);
  });
});
