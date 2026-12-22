// Settings, Integrations: the list of services and each one's own page.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Store } from "../src/store";
import type { AiServer, AiService } from "../src/types";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { settingsScreen } from "../src/screens/settings";

const tick = () => new Promise((r) => setTimeout(r));
const settle = async () => { for (let i = 0; i < 6; i++) await tick(); };

const service = (key: string, patch: Partial<AiService> = {}): AiService =>
  ({ key, name: key[0].toUpperCase() + key.slice(1), summary: `About ${key}`, needs_app: false, manifest: null, reads: [], asks: [], account: null, server: null, ...patch });
const server = (key: string, patch: Partial<AiServer> = {}): AiServer =>
  ({ id: `s-${key}`, name: key, url: `https://${key}.test/mcp`, preset: key, enabled: true, auth_kind: "oauth", header_name: null, header_set: false, oauth_client_id: null, oauth_client_secret_set: false, status: "ready", last_error: null, tools: [], tools_refreshed_at: "2026-12-22T01:00:00Z", ...patch });
const tool = (name: string, allowed = false) => ({ name, read_only: true, allowed });
// Signing in was started and left.
const abandoned = { status: "needs_sign_in", tools_refreshed_at: null } as const;

afterEach(() => { document.body.innerHTML = ""; });

async function open(tab: string, options: { services: AiService[]; connections?: unknown[]; ai?: boolean }) {
  const fake = fakeServer({ aiEnabled: options.ai ?? true, services: options.services, connections: options.connections ?? [] });
  const calls: { method: string; path: string; body: Record<string, unknown> | null }[] = [];
  const fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const path = new URL(String(input)).pathname.replace(/^\/api\/v1/, "");
    if (!path.startsWith("/ai/servers")) return fake.fetch(input, init);
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method: init.method ?? "GET", path, body });
    const answer = path.endsWith("/sign_in") ? { url: "https://aq.test/start" } : server(body?.preset ?? "slack");
    return new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
  await store.refresh();
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  const el = settingsScreen(store, tab).el;
  document.body.append(el);
  await settle();
  const button = (text: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text || b.getAttribute("aria-label") === text);
  const group = (title: string) => [...el.querySelectorAll<HTMLElement>(".group")].find((g) => g.querySelector("h2")?.textContent === title);
  return { el, calls, opened, button, group };
}

describe("the list of services", () => {
  it("counts a service as connected only once its sign-in has worked", async () => {
    const { group } = await open("integrations", { services: [
      service("linear", { server: server("linear"), account: "Studio" }),
      service("notion", { server: server("notion", abandoned) }),
      service("atlassian", { server: server("atlassian", { status: "needs_sign_in" }) }),
      service("todoist")
    ] });
    expect([...group("Connected")!.querySelectorAll(".label")].map((l) => l.textContent)).toEqual(["Linear", "Atlassian"]);
    expect(group("Connected")!.textContent).toContain("Studio");
    expect(group("Connected")!.querySelector("[data-subpage=atlassian] .chip")!.textContent).toBe("Sign-in expired");
    expect([...group("Available")!.querySelectorAll("label")].map((l) => l.textContent)).toEqual(["Notion", "Todoist"]);
  });

  it("starts the sign-in from Connect when nothing has to be filled in", async () => {
    const { button, calls } = await open("integrations", { services: [service("linear")] });
    button("Connect Linear")!.click();
    await settle();
    expect(calls).toEqual([
      { method: "POST", path: "/ai/servers", body: { preset: "linear" } },
      { method: "POST", path: "/ai/servers/s-linear/sign_in", body: {} }
    ]);
  });

  it("gives the reason while Use AI is off", async () => {
    const { button, group } = await open("integrations", { ai: false, services: [service("linear")] });
    expect(button("Connect Linear")!.disabled).toBe(true);
    expect(group("Available")!.textContent).toContain("Turn on Use AI first.");
  });
});

describe("a service's page", () => {
  it("shows why a sign-in could not start, with the way to try again", async () => {
    const refused = "Sign-in could not start: the service refused to register Aquamarine (status 400, invalid_redirect_uri).";
    const { el, button } = await open("integrations/linear", { services: [service("linear", { server: server("linear", { ...abandoned, last_error: refused }) })] });
    expect(el.textContent).toContain(refused);
    expect(button("Connect")!.disabled).toBe(false);
  });

  it("connects Slack with the member's own app when the server has none", async () => {
    const { el, button, calls } = await open("integrations/slack", { services: [service("slack", { needs_app: true, manifest: '{"a":1}' })] });
    expect(el.textContent).not.toContain("Your account");
    expect(el.querySelector(".token")!.textContent).toBe('{"a":1}');
    const [id, value] = el.querySelectorAll<HTMLInputElement>("form input");
    expect(value.type).toBe("password");
    button("Connect")!.click();
    await settle();
    expect(calls).toEqual([]);

    for (const [input, text] of [[id, " 12.34 "], [value, "shh"]] as const) {
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    button("Connect")!.click();
    await settle();
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /ai/servers", "POST /ai/servers/s-slack/sign_in"]);
    expect(calls[0].body).toEqual({ preset: "slack", oauth_client_id: "12.34", oauth_client_secret: "shh" });
  });

  it("allows one group of reading tools and keeps the others as they were", async () => {
    const { el, calls } = await open("integrations/slack", { services: [service("slack", {
      asks: ["Send messages"],
      reads: [{ label: "Search", tools: ["search"] }, { label: "Read channels", tools: ["channel", "thread"] }, { label: "People", tools: ["people"] }],
      server: server("slack", { tools: [tool("search", true), tool("channel"), tool("thread"), tool("send")] })
    })] });
    expect(el.textContent).toContain("Always asks");
    // The service no longer lists the tools of this one.
    expect(el.textContent).not.toContain("People");
    const [, channels] = el.querySelectorAll<HTMLInputElement>("[role=switch]");
    channels.click();
    await settle();
    expect(calls).toEqual([{ method: "PATCH", path: "/ai/servers/s-slack", body: { allowed_tools: ["search", "channel", "thread"] } }]);
  });
});
