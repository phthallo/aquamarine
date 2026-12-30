import { describe, it, expect, vi, beforeAll } from "vitest";

// The browser extension's api.js, run against an in-memory extension storage.
const stored = {};
// "down" fails the fetch, "failing" answers 503, "up" answers.
let server = "down";
const sent = [];
beforeAll(async () => {
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (keys) => Object.fromEntries(keys.filter((k) => k in stored).map((k) => [k, structuredClone(stored[k])])),
        set: async (values) => { Object.assign(stored, structuredClone(values)); }
      }
    }
  });
  vi.stubGlobal("fetch", async (url, init) => {
    if (server === "down") throw new TypeError("Failed to fetch");
    if (server === "failing") return new Response("{}", { status: 503 });
    const body = JSON.parse(init.body);
    sent.push([new URL(url).pathname, init.headers["X-Aquamarine-Account"], body]);
    if (body.scopes?.includes("browser:tasks")) return Response.json({ error: "Scopes must be from read:notes, write:notes, read:extensions:<id> or write:extensions:<id>" }, { status: 422 });
    if (body.device_code === "expired") return Response.json({ error: "That sign-in has expired. Try again." }, { status: 401 });
    if (body.device_code) return Response.json({ token: "new" }, { status: 201 });
    if (body.title === "Refused") return new Response(JSON.stringify({ error: "invalid" }), { status: 422 });
    return new Response(JSON.stringify({ id: "t1", tasks: [{ id: "t1" }] }), { status: 201 });
  });
  Object.assign(stored, { server: "https://s", token: "tok", account: "a1" });
  await import("../../extension/api.js");
});

describe("browser extension offline captures", () => {
  it("keeps captures made while the server is down or failing and sends them in order to their own workspace once it is back, dropping one it refuses", async () => {
    const api = globalThis.AquamarineApi;
    expect(await api.capture("Buy milk")).toBeNull();
    expect(await api.createTask({ title: "Refused" })).toBeNull();
    server = "failing";
    expect(await api.createTask({ title: "Read later", notes: "https://example.com" })).toBeNull();
    await api.save({ account: "a2" });
    expect(await api.capture("Other workspace")).toBeNull();
    expect(await api.waiting()).toBe(4);

    await expect(api.flush()).rejects.toThrow("http_503");
    expect(await api.waiting()).toBe(4);

    server = "up";
    await api.flush();
    expect(sent.map(([path, account, body]) => [path, account, body.text || body.title])).toEqual([["/api/v1/captures", "a2", "Other workspace"]]);
    await api.save({ account: "a1" });
    await api.flush();
    expect(sent.map(([path, account, { id, ...rest }]) => [path, account, rest, typeof id])).toEqual([
      ["/api/v1/captures", "a2", { text: "Other workspace", source: "extension" }, "string"],
      ["/api/v1/captures", "a1", { text: "Buy milk", source: "extension" }, "string"],
      ["/api/v1/tasks", "a1", { title: "Refused" }, "string"],
      ["/api/v1/tasks", "a1", { title: "Read later", notes: "https://example.com" }, "string"]
    ]);
    expect(new Set(sent.map(([, , body]) => body.id)).size).toBe(4);
    expect(await api.waiting()).toBe(0);
    expect(await api.capture("Online")).toMatchObject({ tasks: [{ id: "t1" }] });
  });
});

describe("browser extension waiting pages", () => {
  it("sends the others past one that the server fails on, and keeps one that this device failed on", async () => {
    const api = globalThis.AquamarineApi;
    const real = api.deliver;
    const entry = (id) => ({ server: "https://s", account: "a1", path: "/captures", body: { id } });
    const went = [];
    stored.outbox = ["fails", "full", "goes"].map(entry);
    api.deliver = async ({ body }) => {
      if (body.id === "fails") throw Object.assign(new Error("http_500"), { status: 500 });
      if (body.id === "full" && !went.length) { went.push("full"); throw new Error("Quota exceeded"); }
      went.push(body.id);
    };
    await expect(api.flush()).rejects.toThrow("Quota exceeded");
    expect(stored.outbox.map((e) => e.body.id)).toEqual(["fails", "full", "goes"]);
    await expect(api.flush()).rejects.toThrow("http_500");
    expect(went).toEqual(["full", "full", "goes"]);
    expect(stored.outbox.map((e) => e.body.id)).toEqual(["fails"]);
    api.deliver = real;
    stored.outbox = [];
  });
});

describe("browser extension GitHub sign-in", () => {
  it("signs in on a server from before browser tasks without their scope", async () => {
    server = "up";
    const api = globalThis.AquamarineApi;
    expect(await api.githubToken("https://old", "code", "a1")).toEqual({ token: "new" });
    expect(sent.at(-1)[2]).toMatchObject({ account_id: "a1", scopes: ["read:workspace", "read:tasks", "write:tasks", "read:calendar", "read:routines", "write:notes"] });
    await expect(api.githubToken("https://old", "expired", "a1")).rejects.toThrow("That sign-in has expired. Try again.");
  });
});
