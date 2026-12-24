// Settings, Integrations: the list of services and each one's own page.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Store } from "../src/store";
import type { AiServer, AiService } from "../src/types";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { settingsScreen } from "../src/screens/settings";

const tick = () => new Promise((r) => setTimeout(r));
const settle = async () => { for (let i = 0; i < 6; i++) await tick(); };

const service = (key: string, patch: Partial<AiService> = {}): AiService =>
  ({ key, name: key[0].toUpperCase() + key.slice(1), summary: `About ${key}`, needs_app: false, manifest: null, reads: [], asks: [], account: null, installed: null, install_url: null, server: null, ...patch });
const server = (key: string, patch: Partial<AiServer> = {}): AiServer =>
  ({ id: `s-${key}`, name: key, url: `https://${key}.test/mcp`, preset: key, enabled: true, auth_kind: "oauth", header_name: null, header_set: false, oauth_client_id: null, oauth_client_secret_set: false, status: "ready", last_error: null, tools: [], tools_refreshed_at: "2026-12-22T01:00:00Z", ...patch });
const tool = (name: string, allowed = false) => ({ name, read_only: true, allowed });
// Signing in was started and left.
const abandoned = { status: "needs_sign_in", tools_refreshed_at: null } as const;

afterEach(() => { document.body.innerHTML = ""; });

async function open(tab: string, { ai, ...options }: { services: AiService[]; ai?: boolean; [option: string]: unknown }) {
  const fake = fakeServer({ aiEnabled: ai ?? true, ...options });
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
  return { el, calls, opened, button, group, fake };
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

  it.each([
    ["gmail", "enable Gmail API and Gmail MCP API"],
    ["github", "Register a GitHub App"]
  ])("gives the steps for %s, with the redirect address to copy", async (key, step) => {
    const redirect = "https://aq.test/integrations/mcp/callback";
    const { el } = await open(`integrations/${key}`, { services: [service(key, { needs_app: true, manifest: redirect })] });
    expect(el.querySelector(".token")!.textContent).toBe(redirect);
    expect(el.querySelector("form .steps")!.textContent).toContain(step);
    expect(el.textContent).not.toContain("Slack");
  });

  it("says that GitHub's app has no repository, and asks again on return", async () => {
    const url = "https://github.com/apps/aquamarine-test/installations/new";
    const github = service("github", { account: "mona", installed: false, install_url: url, server: server("github") });
    const { el, calls, opened, button } = await open("integrations/github", { services: [github] });
    const refresh = { method: "POST", path: "/ai/servers/s-github/refresh", body: {} };
    expect(calls).toEqual([refresh]);
    expect(el.textContent).toContain("Not installed on any repository");
    button("Install on GitHub")!.click();
    await settle();
    expect(opened.mock.calls.at(-1)![0]).toBe(url);

    // Installed at GitHub meanwhile.
    github.installed = true;
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(el.textContent).not.toContain("Not installed on any repository");
    expect(button("Choose on GitHub")).toBeDefined();
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(calls).toEqual([refresh, refresh]);
  });

  it("doesn't offer to install the member's own GitHub app from the list it opens", async () => {
    const url = "https://github.com/settings/apps";
    const github = service("github", { account: "mona", installed: false, install_url: url, server: server("github", { oauth_client_id: "Iv23" }) });
    const { opened, button } = await open("integrations/github", { services: [github] });
    expect(button("Install on GitHub")).toBeUndefined();
    button("Open on GitHub")!.click();
    await settle();
    expect(opened.mock.calls.at(-1)![0]).toBe(url);
  });

  it("says where to ask for GitHub's app when the server doesn't know its page", async () => {
    const github = service("github", { account: "mona", installed: false, server: server("github") });
    const { el, button } = await open("integrations/github", { services: [github] });
    expect(el.textContent).toContain("Ask the server's owner for its install page");
    expect(button("Install on GitHub")).toBeUndefined();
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

describe("the Google Calendar page", () => {
  const google = (settings: Record<string, unknown> = {}) => ({
    provider: "google_calendar", name: "Google Calendar", summary: "", configured: true,
    settings: [
      { key: "push_events", label: "Send calendar events to Google", type: "boolean", default: false },
      { key: "calendar_id", label: "Calendar", type: "text", default: "primary" }
    ],
    connection: { status: "connected", connected: true, team_name: null, last_synced_at: null, last_error: null, settings: { push_events: false, calendar_id: "primary", ...settings } }
  });
  const calendars = [
    { id: "primary", name: "Ada", primary: true, writable: true },
    { id: "holidays", name: "Holidays", primary: false, writable: false },
    { id: "work", name: "Work", primary: false, writable: true }
  ];
  const page = (settings: Record<string, unknown>, options: Record<string, unknown>) =>
    open("integrations/google_calendar", { services: [], connections: [google(settings)], ...options });
  const picker = (el: HTMLElement) => el.querySelector<HTMLSelectElement>("select")!;
  const rowOf = (el: HTMLElement, label: string) => [...el.querySelectorAll<HTMLElement>(".row")].find((r) => r.querySelector("label")?.textContent === label);

  it("saves the calendar picked and sets the read-only ones apart", async () => {
    const { el, fake } = await page({}, { googleCalendars: { calendars } });
    expect(picker(el).selectedOptions[0].textContent).toBe("Ada");
    expect([...el.querySelectorAll("optgroup[label='Read only'] option")].map((o) => o.textContent)).toEqual(["Holidays"]);
    expect(rowOf(el, "Calendar")!.textContent).not.toContain("nothing can be sent");

    picker(el).value = "holidays";
    picker(el).dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(fake.state.connections[0].connection.settings.calendar_id).toBe("holidays");
    expect(picker(el).value).toBe("holidays");
    expect(rowOf(el, "Calendar")!.textContent).toContain("nothing can be sent");
  });

  it("keeps a saved calendar that is no longer listed", async () => {
    const { el } = await page({ calendar_id: "gone@group.test" }, { googleCalendars: { calendars } });
    expect(picker(el).value).toBe("gone@group.test");
    expect(rowOf(el, "Calendar")?.textContent).toContain("Not in this Google account any more");
  });

  it("offers to sign in again until the account can list its calendars", async () => {
    const { el, button, fake } = await page({}, { googleCalendars: { sign_in_again: true } });
    expect(picker(el)).toBeNull();
    button("Sign in again")!.click();
    await settle();
    expect(fake.state.requests.some((r) => r.method === "POST" && r.path === "/settings/connections")).toBe(true);

    fake.state.googleCalendars = { calendars };
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(picker(el).value).toBe("primary");
  });

  it("shows why the calendars did not load, with the way to try again", async () => {
    const { el, button, fake } = await page({}, { googleCalendars: { error: "Google did not answer." } });
    expect(rowOf(el, "Calendar")!.textContent).toContain("Google did not answer.");
    fake.state.googleCalendars = { calendars };
    button("Try again")!.click();
    await settle();
    expect(picker(el).value).toBe("primary");
  });

  it("offers the earlier events once sending is on, and says how many are being sent", async () => {
    const { el, button, fake } = await page({}, { googleCalendars: { calendars }, earlierEvents: { ready: 12, repeating: 3, encrypted: 1 } });
    expect(rowOf(el, "Earlier events")).toBeUndefined();
    el.querySelector<HTMLInputElement>("[role=switch]")!.click();
    await settle();
    expect(rowOf(el, "Earlier events")!.textContent).toContain("3 repeating and 1 encrypted can't be sent");

    button("Send 12 events")!.click();
    await settle();
    expect(rowOf(el, "Earlier events")!.textContent).toContain("Sending 12 events");
    expect(button("Send 12 events")).toBeUndefined();
    expect(fake.state.earlierEvents.ready).toBe(0);
  });

  it("offers nothing when no earlier event can be sent", async () => {
    const { el } = await page({ push_events: true }, { googleCalendars: { calendars }, earlierEvents: { ready: 0, repeating: 3, encrypted: 0 } });
    expect(picker(el).value).toBe("primary");
    expect(rowOf(el, "Earlier events")).toBeUndefined();
  });

  it("asks Google nothing for a member who can't change the settings", async () => {
    const { el, fake } = await page({ push_events: true }, { role: "member" });
    expect(rowOf(el, "Calendar")).toBeDefined();
    expect(fake.state.requests.filter((r) => r.path.startsWith("/settings/connections/google_calendar"))).toEqual([]);
  });
});
