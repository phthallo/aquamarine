// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://extension.example.com/task.html#t1" }
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The Task tab as it opens, against a server that refuses to start the task.
const read = (name) => readFileSync(join(process.cwd(), "../extension", name), "utf8");
let stored;
let refusal;
let requests;
let options;
beforeAll(() => {
  const event = { addListener: () => {}, removeListener: () => {} };
  vi.stubGlobal("chrome", {
    tabs: { onUpdated: event, onCreated: event, onRemoved: event },
    permissions: { getAll: async () => ({ origins: [] }) },
    storage: {
      local: {
        get: async (keys) => Object.fromEntries(keys.filter((k) => k in stored).map((k) => [k, structuredClone(stored[k])])),
        set: async (values) => { Object.assign(stored, structuredClone(values)); }
      },
      onChanged: { addListener: () => {} }
    },
    runtime: { getURL: (path) => `chrome-extension://ext/${path}`, getManifest: () => ({ version: "1" }), openOptionsPage: () => { options += 1; } }
  });
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request: async (_name, _options, run) => run({}) } });
  vi.stubGlobal("fetch", async (url, init) => {
    if (url.startsWith("chrome-extension:")) return new Response(read("actions.json"));
    requests.push(`${init.method} ${new URL(url).pathname}`);
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    const [status, code] = refusal;
    return Response.json({ error: "Refused by the server", code }, { status });
  });
});
beforeEach(async () => {
  stored = { server: "https://s", token: "tok", account: "a1", scoped: true };
  requests = [];
  options = 0;
  vi.resetModules();
  const html = read("task.html");
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("<script"));
});

const open = async () => {
  for (const name of ["api", "logins", "connection", "rules", "task"]) await import(`../../extension/${name}.js`);
  await vi.waitFor(() => expect(document.getElementById("state").textContent).not.toBe(""));
  return { state: document.getElementById("state").textContent, signIn: [...document.querySelectorAll("button")].find((b) => b.textContent === "Sign in again") };
};

describe("Task tab", () => {
  it.each([
    ["This sign-in can't run tasks", true, [403, "scope_required"]],
    ["Signed out", true, [401]],
    ["Another task is running", false, [409, "another_task_running"]],
    ["Already started in another browser", false, [409, "already_started"]],
    ["No task", false, [404]],
    ["Ended", false, [410, "ended"]],
    ["Refused by the server", false, [403, "wrong_task_key"]]
  ])("says %j when the server refuses the start, and offers to sign in again: %s", async (text, offered, answer) => {
    refusal = answer;
    const { state, signIn } = await open();
    expect([state, !!signIn]).toEqual([text, offered]);
  });

  it.each([
    ["ends a GitHub sign-in", true, ["DELETE /api/v1/session"]],
    ["leaves a pasted token valid", false, []]
  ])("%s before signing in again to the same workspace", async (_name, scoped, ended) => {
    stored.scoped = scoped;
    refusal = [403, "scope_required"];
    const { signIn } = await open();
    signIn.click();
    await vi.waitFor(() => expect(options).toBe(1));
    expect(requests.slice(1)).toEqual(ended);
    expect(stored).toMatchObject({ server: "https://s", token: "", account: "a1", signedOut: true });
  });
});
