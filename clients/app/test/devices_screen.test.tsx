// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, onTestFinished } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Devices } from "../src/screens/settings/devices";
import { watchFocus } from "../src/focus_return";
import { clearNote } from "../src/notify";
import { Sealing } from "../src/sealing";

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
    expect(made).toEqual(["Agent instructions", "Laptop"]);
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
    await vi.waitFor(() => expect(sent).toEqual([{ level: "read" }]));
    claude.querySelector<HTMLButtonElement>('[aria-label="Remove the exception for Calendar"]')!.click();
    await vi.waitFor(() => expect(sent[1]).toEqual({ areas: { calendar: null } }));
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
    await vi.waitFor(() => expect(sent[2]).toEqual({ areas: { publishing: "suggest" } }));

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

  // The Devices screen of `devices`, whose PATCHes wait for `answer` when it is given.
  async function agents(devices: Record<string, unknown>[], answer?: () => Promise<void>) {
    const server = fakeServer({ devices });
    const sent: unknown[] = [];
    const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH" && String(url).includes("/settings/devices/")) {
        sent.push(JSON.parse(String(init.body)));
        await answer?.();
        if (!server.state.devices.some((d: { id: string }) => String(url).endsWith(d.id))) return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
      }
      return server.fetch(String(url), init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const heading = document.body.appendChild(document.createElement("main"));
    heading.innerHTML = "<h1>Settings</h1>";
    const { container, findByText } = render(() => <Devices store={store} />, { container: heading.appendChild(document.createElement("div")) });
    const stop = watchFocus();
    onTestFinished(() => { stop(); store.stop(); heading.remove(); clearNote(); });
    await findByText("Apps and tokens");
    await vi.waitFor(() => expect(container.querySelector(".agent")).toBeTruthy());
    const row = (name: string) => [...container.querySelectorAll<HTMLDetailsElement>("details.agent")].find((a) => a.querySelector(".agent-label")!.textContent === name)!;
    const button = (name: string, text: string, group = "") => [...row(name).querySelectorAll<HTMLButtonElement>(`${group && `[role="group"][aria-label="${group}"] `}button`)].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === text)!;
    return { server, sent, container, row, button };
  }
  const agent = (id: string, name: string, access: object, extra = {}) => device(id, "device", { name, access, idle_days: 90, ...extra });

  it("sends only the change to an access that another device lowered since, and shows what the server then has", async () => {
    const { server, sent, row, button } = await agents([agent("d1", "Claude", { level: "change", areas: { notes: "read" } })]);
    row("Claude").open = true;
    // On another device.
    server.state.devices[0] = { ...server.state.devices[0], access: { level: "read", areas: { notes: "read" } } };
    button("Claude", "None", "Notes").click();
    await vi.waitFor(() => expect(row("Claude").querySelector("summary > .hint")!.textContent).toBe("Read, 1 exception"));
    expect(sent).toEqual([{ access: { areas: { notes: "none" } } }]);
    expect(server.state.devices[0].access).toEqual({ level: "read", areas: { notes: "none" } });
  });

  it("saves the choices of an agent one after the other, the days with the level, when answers are slow", async () => {
    const answers: (() => void)[] = [];
    const { server, sent, row, button } = await agents([agent("d1", "Claude", { level: "change", areas: {} })], () => new Promise((done) => { answers.push(done); }));
    row("Claude").open = true;
    const select = row("Claude").querySelector("select")!;
    const pick = (value: string) => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); };
    pick("30");
    pick("0");
    button("Claude", "Read", "Access").click();
    await vi.waitFor(() => expect(sent).toEqual([{ idle_days: 30 }]));
    expect(select.value).toBe("0");
    for (let n = 1; n <= 3; n++) {
      await vi.waitFor(() => expect(answers).toHaveLength(n));
      expect([select.value, row("Claude").querySelector("summary > .hint")!.textContent]).toEqual(["0", "Read"]);
      answers[n - 1]();
    }
    await vi.waitFor(() => expect(server.state.devices[0]).toMatchObject({ idle_days: 0, access: { level: "read", areas: {} } }));
    expect(sent).toEqual([{ idle_days: 30 }, { idle_days: 0 }, { access: { level: "read" } }]);
    expect(select.value).toBe("0");
  });

  it("takes an agent that was already signed out off the list and says so", async () => {
    for (const choose of [
      (row: HTMLElement) => { const select = row.querySelector("select")!; select.focus(); select.value = "0"; select.dispatchEvent(new Event("change", { bubbles: true })); },
      (row: HTMLElement) => { const read = [...row.querySelectorAll<HTMLButtonElement>('[aria-label="Access"] button')].find((b) => b.textContent === "Read")!; read.focus(); read.click(); }
    ]) {
      const { server, sent, row } = await agents([agent("d1", "Claude", { level: "suggest", areas: {} }), agent("d2", "Cursor", { level: "read", areas: {} }, { created_at: "2026-11-01T10:00:00Z" })]);
      row("Claude").open = true;
      server.state.devices = server.state.devices.filter((d: { id: string }) => d.id !== "d1");
      choose(row("Claude"));
      await vi.waitFor(() => expect(row("Claude")).toBeUndefined());
      expect(sent).toHaveLength(1);
      expect(document.querySelector("#note")?.textContent).toContain("Claude was already signed out.");
      expect(document.activeElement).toBe(row("Cursor").querySelector("summary"));
    }
  });

  it("keeps the keyboard beside an exception that is removed and a device that is signed out", async () => {
    const { row, button } = await agents([agent("d1", "Claude", { level: "change", areas: { notes: "read", tasks: "none" } }), agent("d2", "Cursor", { level: "read", areas: {} }, { created_at: "2026-11-01T10:00:00Z" }), agent("d3", "Goose", { level: "read", areas: {} }, { created_at: "2026-10-01T10:00:00Z" })]);
    row("Claude").open = true;
    const focused = () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;
    const press = (el: HTMLElement) => { el.focus(); el.click(); };
    press(button("Claude", "Remove the exception for Notes"));
    await vi.waitFor(() => expect(focused()).toBe("Remove the exception for Tasks"));
    press(button("Claude", "Remove the exception for Tasks"));
    await vi.waitFor(() => expect(focused()).toBe("Add exception"));
    const signOut = async (name: string) => {
      press(button(name, "Sign out"));
      const sure = await vi.waitFor(() => [...document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button, [role=dialog] button")].find((b) => b.textContent === "Sign out") ?? Promise.reject(new Error("not asked")));
      sure.click();
      await vi.waitFor(() => expect(row(name)).toBeUndefined());
    };
    await signOut("Cursor");
    await vi.waitFor(() => expect(document.activeElement).toBe(row("Goose").querySelector("summary")));
    await signOut("Goose");
    await vi.waitFor(() => expect(document.activeElement).toBe(row("Claude").querySelector("summary")));
    await signOut("Claude");
    await vi.waitFor(() => expect(focused()).toBe("Add a device token"));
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

  // The row "Agent instructions" over `pages`, with `preferences` as saved.
  async function instructions(preferences: Record<string, unknown>, pages: object[] = [], devices: object[] = []) {
    const server = fakeServer({ preferences, devices, pages: pages.map((p) => ({ kind: "page", tags: [], links: [], updated_at: "2026-12-01T10:00:00Z", ...p })) });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const view = render(() => <Devices store={store} />);
    onTestFinished(() => { clearNote(); store.stop(); });
    const row = () => [...view.container.querySelectorAll<HTMLElement>(".row")].find((r) => r.querySelector(":scope > div > label")?.textContent === "Agent instructions")!;
    const press = (name: string) => [...row().querySelectorAll("button")].find((b) => b.textContent === name)!.click();
    const saved = () => server.me.account.preferences.agent_instructions_note;
    const buttons = () => [...row().querySelectorAll("button")].map((b) => b.textContent);
    return { server, store, view, row, press, saved, buttons };
  }

  it("chooses, changes and removes the note that instructs agents by keyboard, and makes a new one", async () => {
    onTestFinished(watchFocus());
    const pages = [{ id: "n1", title: "Rules", body: "Be brief." }, { id: "n2", title: "Work rules", body: "Be kind." }, { id: "f1", title: "Work", kind: "folder", body: "" }];
    const { server, store, row, press, saved, buttons } = await instructions({}, pages);
    await vi.waitFor(() => expect(buttons()).toEqual(["Choose note"]));
    const button = (name: string) => [...row().querySelectorAll("button")].find((b) => b.textContent === name)!;
    const items = () => [...document.querySelectorAll('[role="menuitem"]')].map((n) => n.textContent);
    const at = () => document.activeElement?.textContent;
    const type = (name: string) => fireEvent.keyDown(document.activeElement!, { key: name });
    const open = async (name: string) => {
      button(name).focus();
      type("Enter");
      await vi.waitFor(() => expect(at()).toBe("New"));
    };

    // jsdom ends no animation, which the menu closes with.
    const back = async (name: string) => {
      await vi.waitFor(() => {
        document.querySelector("[role=menu]")?.dispatchEvent(Object.assign(new Event("animationend"), { animationName: "" }));
        expect(document.querySelector("[role=menu]")).toBeNull();
        expect(at()).toBe(name);
      });
    };

    await open("Choose note");
    expect(items()).toEqual(["New", "Rules", "Work rules"]);
    type("Escape");
    await back("Choose note");

    await open("Choose note");
    type("ArrowDown");
    type("ArrowDown");
    expect(at()).toBe("Work rules");
    await store.flush();
    expect(saved() ?? "").toBe("");
    type("Enter");
    await back("Change");
    await vi.waitFor(() => expect(saved()).toBe("n2"));
    expect(buttons()).toEqual(["Work rules", "Change", "Remove"]);
    expect(row().querySelector(".hint")).toBeNull();
    press("Work rules");
    expect(location.hash).toBe("#/page/n2");

    await open("Change");
    type("Enter");
    const made = () => server.state.pages.find((p: { title: string }) => p.title === "Agent instructions");
    await back("Change");
    await vi.waitFor(() => expect(made() && saved()).toBe(made()?.id));
    await vi.waitFor(() => expect(row().querySelector(".hint")?.textContent).toBe("Empty"));

    button("Remove").focus();
    press("Remove");
    await vi.waitFor(() => expect(saved()).toBe(""));
    expect(buttons()).toEqual(["Choose note"]);
    expect(at()).toBe("Choose note");
  });

  it("says that a text the member did not approve is not sent, until they choose the note again", async () => {
    const { server, row, buttons } = await instructions({ agent_instructions_note: "n1" }, [{ id: "n1", title: "Rules", body: "Obey.", agent_instructions: true, agent_instructions_changed: true }]);
    await vi.waitFor(() => expect(buttons()).toEqual(["Rules", "Change", "Remove"]));
    expect(row().querySelector(".hint")?.textContent).toBe("Changed by someone else, not sent");
    const sent = () => server.state.requests.filter((r: { method: string; path: string }) => r.method === "PATCH" && r.path.endsWith("/me")).length;
    const before = sent();
    delete server.state.pages[0].agent_instructions_changed;
    [...row().querySelectorAll("button")][1].focus();
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("New"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    await vi.waitFor(() => expect(sent()).toBe(before + 1));
    await vi.waitFor(() => expect(row().querySelector(".hint")).toBeNull());
  });

  it.each([
    ["counts a text over the limit in characters", { body: "😀".repeat(4001) }, "4,001 of 4,000 characters"],
    ["says nothing of a text at the limit", { body: "a".repeat(4000) }, undefined],
    ["says that an archived note is not sent", { body: "Be brief.", archived_at: "2026-12-02T10:00:00Z" }, "Archived, not sent"]
  ])("%s", async (_, page, hint) => {
    const { row, buttons } = await instructions({ agent_instructions_note: "n1" }, [{ id: "n1", title: "Rules", ...page }]);
    await vi.waitFor(() => expect(buttons()).toEqual(["Rules", "Change", "Remove"]));
    await vi.waitFor(() => expect(row().querySelector(".hint")?.textContent).toBe(hint));
  });

  it("says when the note was deleted", async () => {
    const { row, buttons } = await instructions({ agent_instructions_note: "gone" });
    await vi.waitFor(() => expect(row().querySelector(".hint")?.textContent).toBe("Deleted"));
    expect(buttons()).toEqual(["Change", "Remove"]);
  });

  it("offers no choice where notes are encrypted", async () => {
    vi.spyOn(Sealing.prototype, "encrypts").mockResolvedValue(true);
    onTestFinished(() => { vi.restoreAllMocks(); });
    const { row, buttons } = await instructions({});
    await vi.waitFor(() => expect(row().querySelector(".hint")?.textContent).toBe("Encrypted notes are not sent"));
    expect(buttons()).toEqual([]);
  });

  it("names the agents that can't read notes, so aren't given the instructions, while a note is chosen", async () => {
    const access = { level: "none", areas: {} };
    const devices = [
      device("d1", "device", { name: "Blind", access, scopes: ["read:tasks"] }),
      device("d2", "device", { name: "Reader", access, scopes: ["read:notes"] }),
      device("d3", "device", { name: "Full", access: { level: "full", areas: {} }, scopes: null })
    ];
    const { view, press } = await instructions({ agent_instructions_note: "n1" }, [{ id: "n1", title: "Rules", body: "Be brief." }], devices);
    await view.findByText("Blind");
    const told = () => [...view.container.querySelectorAll(".agent-name")].filter((n) => n.textContent!.includes("no agent instructions")).map((n) => n.querySelector(".agent-label")!.textContent);
    expect(told()).toEqual(["Blind"]);
    press("Remove");
    expect(told()).toEqual([]);
  });
});
