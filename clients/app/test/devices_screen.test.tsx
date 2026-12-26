// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Devices } from "../src/screens/settings/devices";

afterEach(cleanup);

const device = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({
  id, kind, name: null, user_agent: null, ip_address: null, last_used_at: null, created_at: "2026-12-01T10:00:00Z", current: false, ...extra
});

const key = (el: HTMLElement, name: string) => { el.focus(); el.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })); };

describe("sign-in and devices", () => {
  it("names browsers by browser and system, puts this one first, and folds extension tokens apart", async () => {
    const server = fakeServer({
      devices: [
        device("b1", "browser", { user_agent: "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0", last_used_at: "2026-12-12T10:00:00Z" }),
        device("b2", "browser", { user_agent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", current: true }),
        device("b3", "browser", { user_agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1" }),
        device("d1", "device", { name: "Laptop" }),
        device("e1", "extension", { name: "People" }),
        device("e2", "extension", { name: "Personal" })
      ]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const { container } = render(() => <Devices store={store} />);
    await vi.waitFor(() => expect(container.querySelector(".token-group")).not.toBeNull());

    const groups = [...container.querySelectorAll<HTMLElement>(".group")];
    const labels = (root: Element) => [...root.querySelectorAll(".row > div > label")].map((l) => l.textContent);
    const browsers = groups.find((g) => g.querySelector("h2")?.textContent === "Browsers")!;
    expect(labels(browsers)).toEqual(["Chrome on Linux", "Firefox on Linux", "Safari on iOS"]);
    expect(browsers.querySelector(".hint")!.textContent).toMatch(/^This device/);
    const tokens = container.querySelector<HTMLDetailsElement>(".token-group")!;
    expect(tokens.open).toBe(false);
    expect(labels(tokens)).toEqual(["People", "Personal"]);
    // The tokens the member made are listed above, without the extensions'.
    const made = [...groups[0].querySelectorAll(".row > div > label")].filter((l) => !l.closest(".token-group, .share-context")).map((l) => l.textContent);
    expect(made).toEqual(["Laptop"]);
    store.stop();
  });

  it("counts the areas a token is limited to and lists each one when the count is opened", async () => {
    const server = fakeServer({
      devices: [
        device("d1", "device", { name: "Claude", scopes: ["read:notes", "write:notes", "read:calendar", "read:extensions:recipes", "run:workflows", "browser:tasks", "write:settings:theme"] }),
        device("d2", "device", { name: "Script", scopes: ["read:notes", "write:notes"] })
      ]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const { findByLabelText, getByText, getAllByRole } = render(() => <Devices store={store} />);
    const count = await findByLabelText("Limited to 6 areas, Claude");
    expect(count.textContent).toBe("Limited to 6 areas");
    const list = count.closest("details")!;
    expect(getByText(/limited to notes \(read and change\)$/)).toBeTruthy();
    expect(list.open).toBe(false);
    count.click();
    expect(list.open).toBe(true);
    expect(getAllByRole("listitem").map((li) => li.textContent)).toEqual(["notes (read and change)", "calendar (read)", "recipes extension (read)", "workflows (run)", "browser tasks (run)", "saved themes (add)"]);
    store.stop();
  });

  it("shows an agent's use and level in its row, and opens to its access without closing on a change", async () => {
    const server = fakeServer({
      devices: [
        device("d1", "device", { name: "Claude <b>", last_used_at: new Date().toISOString(), access: { level: "suggest", areas: { calendar: "read" } } }),
        device("d2", "device", { name: "Script", access: { level: "none", areas: { tasks: "change" } } }),
        device("d3", "device", { name: "Laptop" })
      ]
    });
    const sent: unknown[] = [];
    let refuse = false;
    const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH" && String(url).includes("/settings/devices/")) {
        sent.push(JSON.parse(String(init.body)).access);
        if (refuse) return new Response(JSON.stringify({ error: "no" }), { status: 403 });
      }
      return server.fetch(String(url), init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const { container, findByText } = render(() => <Devices store={store} />);
    await findByText("Claude <b>");
    const agents = [...container.querySelectorAll<HTMLDetailsElement>("details.agent")];
    expect(agents.map((a) => [...a.querySelectorAll("summary span:not(.agent-name)")].map((s) => s.textContent))).toEqual([
      ["Claude <b>", "used just now", "Suggest, 1 exception"],
      ["Script", "never used", "Limited to 1 area"]
    ]);
    const [claude] = agents;
    claude.open = true;
    const press = (group: string, level: string) => [...claude.querySelectorAll<HTMLButtonElement>(`[role="group"][aria-label="${group}"] button`)].find((b) => b.textContent === level)!.click();
    const chosen = (group: string) => claude.querySelector(`[role="group"][aria-label="${group}"] [aria-pressed="true"]`)?.textContent;

    press("Access", "Read");
    await vi.waitFor(() => expect(sent).toEqual([{ level: "read", areas: { calendar: "read" } }]));
    claude.querySelector<HTMLButtonElement>('[aria-label="Remove the exception for Calendar"]')!.click();
    await vi.waitFor(() => expect(sent[1]).toEqual({ level: "read", areas: {} }));
    expect(claude.isConnected && claude.open).toBe(true);
    expect(claude.querySelector("summary > .hint")!.textContent).toBe("Read");

    // An added exception sends nothing until its level is picked.
    const trigger = [...claude.querySelectorAll("button")].find((b) => b.textContent === "Add exception")!;
    key(trigger, "Enter");
    const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === "Publishing") ?? Promise.reject(new Error("no Publishing")));
    key(item, "Enter");
    await vi.waitFor(() => expect(chosen("Publishing")).toBe("None"));
    expect(sent).toHaveLength(2);
    press("Publishing", "Suggest");
    await vi.waitFor(() => expect(sent[2]).toEqual({ level: "read", areas: { publishing: "suggest" } }));

    refuse = true;
    press("Access", "Change");
    expect(chosen("Access")).toBe("Change");
    await vi.waitFor(() => expect(chosen("Access")).toBe("Read"));
    store.stop();
  });

  it("picks after how long an unused agent is signed out, and shows the old choice when that fails", async () => {
    const access = { level: "suggest", areas: {} };
    const server = fakeServer({ devices: [device("d1", "device", { name: "Claude", access, idle_days: 90 }), device("d2", "device", { name: "Phone", access: { level: "full", areas: {} } })] });
    const sent: unknown[] = [];
    let refuse = false;
    const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH" && String(url).includes("/settings/devices/")) sent.push(JSON.parse(String(init.body)));
      if (init?.method === "PATCH" && refuse) return new Response(JSON.stringify({ error: "no" }), { status: 403 });
      return server.fetch(String(url), init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const { container, findByLabelText, getAllByLabelText } = render(() => <Devices store={store} />);
    const select = await findByLabelText("Sign out when unused for") as HTMLSelectElement;
    expect(getAllByLabelText("Sign out when unused for")).toHaveLength(1);
    expect(select.value).toBe("90");
    expect([...select.options].map((o) => o.textContent)).toEqual(["30 days", "90 days", "1 year", "Never"]);
    const pick = (value: string) => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); };
    pick("0");
    await vi.waitFor(() => expect(sent).toEqual([{ idle_days: 0 }]));
    refuse = true;
    pick("30");
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    await vi.waitFor(() => expect(select.value).toBe("0"));

    // Full access has no such choice until a level takes its place.
    refuse = false;
    const phone = container.querySelectorAll<HTMLDetailsElement>("details.agent")[1];
    [...phone.querySelectorAll("button")].find((b) => b.textContent === "Read")!.click();
    await vi.waitFor(() => expect(phone.querySelector("select")?.value).toBe("90"));
    store.stop();
  });

  it("turns Share context on for a token, and back off when the server refuses, with its list of areas left open", async () => {
    const server = fakeServer({ devices: [device("d1", "device", { name: "Laptop", scopes: ["read:notes", "read:tasks", "read:calendar"] })] });
    const sent: unknown[] = [];
    let refuse = false;
    const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH" && new URL(String(url)).pathname === "/api/v1/settings/devices/d1") {
        sent.push(JSON.parse(String(init.body)));
        return refuse ? new Response(JSON.stringify({ error: "no" }), { status: 403 }) : new Response(null, { status: 204 });
      }
      return server.fetch(String(url), init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const { getByLabelText, getByText } = render(() => <Devices store={store} />);
    const share = () => getByLabelText("Share context") as HTMLInputElement;
    await vi.waitFor(() => expect(share().checked).toBe(false));
    getByText("Limited to 3 areas").click();
    share().click();
    await vi.waitFor(() => expect(sent).toEqual([{ share_context: true }]));
    expect(share().checked).toBe(true);
    refuse = true;
    share().click();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    await vi.waitFor(() => expect(share().checked).toBe(true));
    // Two quick clicks, both refused.
    share().click();
    share().click();
    await vi.waitFor(() => expect(sent).toHaveLength(4));
    await new Promise((resolve) => setTimeout(resolve));
    expect(share().checked).toBe(true);
    expect(getByText("Limited to 3 areas").closest("details")!.open).toBe(true);
    store.stop();
  });
});
