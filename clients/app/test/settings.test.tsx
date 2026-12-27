// @vitest-environment jsdom
import { describe, it, expect, onTestFinished, vi } from "vitest";
import { Store } from "../src/store";
import { CODE_REFUSALS, fakeAi, fakeServer, memoryStorage, SIGN_IN_CODE } from "./fake_server.js";
import { settingsScreen } from "../src/screens/settings";
import { settingsTabSlug, SETTINGS_TABS } from "../src/screens/settings_tabs";
import { PREFERENCE_GROUPS } from "../src/preference_fields.js";
import { PRESETS, exportTheme, snapshot } from "../src/theme";
import { saveFile } from "../src/platform.js";
import { render } from "solid-js/web";
import { fireEvent } from "@solidjs/testing-library";
import { CalendarSources } from "../src/screens/settings/connections";
import { IntegrationPage, Integrations } from "../src/screens/settings/integrations";
import { keysFor } from "../src/collection_keys";
import { createSpeech } from "../src/speech";
import { memoryIdb } from "./memory_idb";
import { keepDamaged } from "./account_key_fixture";

vi.mock("../src/platform.js", async (original) => ({ ...(await original<object>()), inTauri: () => false, openExternal: vi.fn(), localFs: () => null, saveFile: vi.fn(async () => true) }));

const tick = () => new Promise((r) => setTimeout(r, 0));
const leaveButton = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Leave Personal");

async function open(preferences: Record<string, unknown>, tab?: string, options: Record<string, unknown> = {}) {
  const server = fakeServer({ preferences, ...options });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeAi(server, []).fetch });
  await store.refresh();
  const el = settingsScreen(store, tab).el;
  document.body.append(el);
  const show = (name: string) => el.querySelector<HTMLElement>(`#settings-tab-${settingsTabSlug(name)}`)!.click();
  const button = (text: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text || b.getAttribute("aria-label") === text)!;
  const rowOf = (label: string) => [...el.querySelectorAll<HTMLElement>(".row")].find((r) => r.querySelector("label")?.textContent === label)!;
  return { server, store, el, show, button, rowOf };
}

const device = memoryIdb();
// Settings opened with a damaged file on this device.
async function openWithDamaged(tab: string, options?: Record<string, unknown>) {
  vi.stubGlobal("indexedDB", device.indexedDB);
  onTestFinished(() => { vi.useRealTimers(); vi.unstubAllGlobals(); device.empty(); });
  const opened = await open({}, tab, options);
  await keepDamaged(opened.server, opened.store);
  return opened;
}

const tagNames = (el: ParentNode) => [...el.querySelectorAll(".tag-name")].map((n) => n.textContent!.replace(/^#/, ""));
const openTag = (el: ParentNode, name: string) => {
  const row = [...el.querySelectorAll<HTMLButtonElement>(".tag-open")].find((b) => b.querySelector(".tag-name")?.textContent === `#${name}`)!;
  if (row.getAttribute("aria-expanded") !== "true") row.click();
};

const change = (input: HTMLInputElement, patch: Partial<HTMLInputElement>) => {
  Object.assign(input, patch);
  input.dispatchEvent(new Event("change"));
};
const type = (input: HTMLInputElement, value: string) => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); };

describe("settings", () => {
  it("gives every preference a control on some tab or one of its subpages", async () => {
    // Search answers on, as their model is offered only then, and one
    // connection, as the sync interval is shown only then. Quiet hours and
    // the digest on, as their times are shown only then.
    const connection = { status: "connected", connected: true, team_name: null, last_synced_at: null, last_error: null, settings: {} };
    const { el, show } = await open({ font: "serif", work_days: ["monday"], focus_minutes: 25, ai_enabled: true, timezone: "Europe/London", custom_css: "", double_click_new_tab: true, quiet_hours: true, digest: true }, undefined,
      { connections: [{ provider: "github", name: "GitHub", summary: "", configured: true, settings: [], connection }] });
    expect([...el.querySelectorAll("[role=tab]")].map((t) => t.textContent)).toEqual([
      "General", "Appearance", "Workday", "Behaviour", "Models and tools", "History",
      "Workspace", "Tags", "Integrations", "Extensions", "Data", "Sign-in and devices", "Encryption", "About"
    ]);
    const shown = new Set<string>();
    const collect = () => { for (const n of el.querySelectorAll("[id^=pref-]")) shown.add(n.id.slice("pref-".length)); };
    for (const tab of SETTINGS_TABS) {
      show(tab);
      await tick();
      collect();
      // Link rows open another screen, not a subpage.
      for (let i = 0; i < el.querySelectorAll("button.subpage-link").length; i++) {
        el.querySelectorAll<HTMLElement>("button.subpage-link")[i].click();
        await tick();
        collect();
        el.querySelector<HTMLElement>(".settings-crumb")!.click();
      }
    }
    // The presets and colour overrides on the Theme tab set theme and
    // accent; the Workflows screen's header has "Pause all".
    const elsewhere = ["theme", "accent", "background_paused"];
    const missing = PREFERENCE_GROUPS.flatMap((g) => g.fields.map((f) => f.key)).filter((key) => !elsewhere.includes(key) && !shown.has(key));
    expect(missing, "preferences with no control").toEqual([]);
  });

  it("takes back the answer about the browser's voice service, and the microphone asks again", async () => {
    onTestFinished(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); });
    vi.stubGlobal("webkitSpeechRecognition", class { start() {} abort() {} });
    vi.spyOn(navigator, "vendor", "get").mockReturnValue("Apple Computer, Inc.");
    const LABEL = "Use Apple for voice";
    const speech = createSpeech({ account: () => "u1.a1", text: () => "", caret: () => 0, write: () => {} });
    await tick();
    const before = await open({}, "general");
    expect(before.rowOf("Start page")).toBeDefined();
    expect(before.rowOf(LABEL)).toBeUndefined();
    before.el.remove();
    speech.toggle();
    speech.agree();
    speech.leave();

    const { el, rowOf } = await open({}, "general");
    const input = () => rowOf(LABEL).querySelector("input")!;
    expect(input().checked).toBe(true);
    input().click();
    expect(input().checked).toBe(false);
    speech.toggle();
    expect(speech.line()).toBe("Apple gets the audio and may send it online");
    // Agreed again in a write box beside the open page.
    speech.agree();
    speech.leave();
    expect(input().checked).toBe(true);
    input().click();
    el.remove();
    const after = await open({}, "general");
    expect(after.rowOf(LABEL)).toBeUndefined();
    after.el.remove();
  });

  it("puts the shown section in the address in the main view, and is rebuilt for any other address", async () => {
    const server = fakeServer({ preferences: {} });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = settingsScreen(store, "appearance");
    const leaf = document.createElement("div");
    leaf.className = "main-leaf";
    leaf.append(screen.el);
    document.body.append(leaf);
    try {
      screen.el.querySelector<HTMLElement>(`#settings-tab-${settingsTabSlug("Integrations")}`)!.click();
      expect(location.hash).toBe("#/settings/integrations");
      expect(screen.show!("settings/integrations")).toBe(true);
      expect(screen.show!("settings/appearance")).toBe(false);
      screen.el.querySelector<HTMLElement>("[data-subpage=webhooks]")!.click();
      expect(location.hash).toBe("#/settings/integrations/webhooks");
    } finally {
      screen.dispose!();
      leaf.remove();
      location.hash = "";
    }
  });

  it("saves a change as soon as it is made", async () => {
    const { store, el, show } = await open({ work_days: ["monday"], focus_minutes: 25, weekly_report_email: true }, "workday");
    const focus = el.querySelector<HTMLInputElement>('input[type="number"]')!;
    change(focus, { value: "40" });
    expect(store.preferences.focus_minutes).toBe(40);
    change(focus, { value: "999" });
    expect(store.preferences.focus_minutes).toBe(240);
    change(focus, { value: "" });
    expect(store.preferences.focus_minutes).toBe(240);
    expect(focus.value).toBe("240");

    const tuesday = el.querySelector<HTMLInputElement>(".checks input[aria-label='Tuesday']")!;
    change(tuesday, { checked: true });
    expect(store.preferences.work_days).toEqual(["monday", "tuesday"]);

    const weekly = el.querySelector<HTMLInputElement>("#pref-weekly_report_email")!;
    change(weekly, { checked: false });
    expect(store.preferences.weekly_report_email).toBe(false);
  });

  // A switch for on or off, a segmented control for two or three options,
  // a select (or the time zone picker) for four or more; one per row, so
  // every row has one height.
  it("gives each General row one control, chosen by its number of options", async () => {
    const { el } = await open({ double_click_new_tab: true }, "general");
    await tick();
    const rows = [...el.querySelectorAll<HTMLElement>(".settings-panel .row")].filter((r) => r.querySelector("label"));
    expect(rows.length).toBeGreaterThan(6);
    for (const row of rows) {
      const name = row.querySelector("label")!.textContent;
      const controls = row.querySelectorAll("select, .segment, input, .tz-trigger");
      expect(controls.length, name!).toBe(1);
      const control = controls[0];
      if (control.matches("select")) expect((control as HTMLSelectElement).options.length, name!).toBeGreaterThanOrEqual(4);
      if (control.matches(".segment")) expect(control.querySelectorAll("button").length, name!).toBeLessThanOrEqual(3);
    }
    el.remove();
  });

  it("shows the double-click speed only once double-click new tab is turned on, which it is not by default", async () => {
    const { store, el } = await open({}, "general");
    expect(el.querySelector("#pref-double_click_ms")).toBeNull();
    change(el.querySelector<HTMLInputElement>("#pref-double_click_new_tab")!, { checked: true });
    await tick();
    expect(store.preferences.double_click_new_tab).toBe(true);
    expect(el.querySelector("#pref-double_click_ms")).not.toBeNull();
    el.remove();
  });

  it("locks workspace settings for a plain member and lets the owner set roles", async () => {
    const member = await open({ double_click_new_tab: true }, "general", { role: "member" });
    expect(member.el.querySelector<HTMLInputElement>("#pref-week_start")!.closest("fieldset")!.disabled).toBe(true);
    expect(member.el.querySelector("#pref-double_click_ms")!.closest("fieldset")).toBeNull();
    member.show("Workday");
    expect(member.el.querySelector<HTMLInputElement>("#pref-focus_minutes")!.closest("fieldset")!.disabled).toBe(true);
    // The hours without AI are the member's own.
    const hours = member.rowOf("AI doesn't schedule between");
    const [from, until] = [...hours.querySelectorAll<HTMLInputElement>("input[type=time]")];
    expect([from, until].map((input) => [input.value, input.closest("fieldset")])).toEqual([["", null], ["", null]]);
    change(from, { value: "21:00" });
    change(until, { value: "09:00" });
    expect(member.store.preferences).toMatchObject({ ai_off_start: "21:00", ai_off_end: "09:00" });
    change(from, { value: "" });
    expect(member.store.preferences.ai_off_start).toBe("");
    member.show("Behaviour");
    await tick();
    expect(member.el.querySelector<HTMLInputElement>("#pref-journal_sweep")!.closest("fieldset")!.disabled).toBe(true);
    member.el.remove();

    const bo = { id: "m2", role: "member", user_id: "u2", name: "Bo", email_address: "bo@example.com", you: false, created_at: "2026-11-02T10:00:00Z" };
    const ada = { id: "m1", role: "owner", user_id: "u1", name: "Ada", email_address: "ada@example.com", you: true, created_at: "2026-11-01T10:00:00Z" };
    const { server, el } = await open({}, "workspace", { members: [ada, bo] });
    await tick();
    const role = el.querySelector<HTMLSelectElement>('select[aria-label="Role of Bo"]')!;
    role.value = "admin";
    role.dispatchEvent(new Event("change"));
    await tick();
    expect(server.state.members.find((m: { id: string }) => m.id === "m2").role).toBe("admin");
    expect(el.querySelector('select[aria-label="Role of Ada"]')).toBeNull();
  });

  it("adds an agent apart from the members, offers it as an assignee, and deletes it only once Undo has passed", async () => {
    const bo = { user_id: "agent-bo", name: "Rook", owner_id: "u2", owner_name: "Bo", yours: false, memory_page_id: null, created_at: "2026-12-01T10:00:00Z" };
    const { server, store, el, rowOf, button } = await open({}, "workspace", { aiEnabled: true, agents: [bo] });
    await vi.waitFor(() => expect(button("Add agent")).toBeDefined());
    expect(rowOf("Rook").querySelector(".hint")!.textContent).toBe("Made by Bo");
    button("Add agent").click();
    await tick();
    const form = el.querySelector<HTMLFormElement>(".agents form")!;
    const field = (label: string) => [...form.querySelectorAll("label.field")].find((f) => f.querySelector(".label")!.textContent === label)!.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea")!;
    fireEvent.input(field("Name"), { target: { value: " Scout " } });
    fireEvent.input(field("Instructions"), { target: { value: "Find flights.\nList them." } });
    fireEvent.submit(form);
    await vi.waitFor(() => expect(rowOf("Scout")).toBeDefined());
    expect(server.state.agents.at(-1)).toMatchObject({ name: "Scout", instructions: "Find flights.\nList them.", provider_id: null });
    expect(rowOf("Scout").querySelector(".hint")!.textContent).toBe("Find flights.");
    // An agent is assignable but does not make a workspace of one shared.
    expect(store.assignable.map((m) => m.name)).toEqual(["Ada", "Rook", "Scout"]);
    expect(store.shared).toBe(false);

    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      button("Delete").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(rowOf("Rook")).toBeUndefined();
      expect(server.state.agents.map((a: { name: string }) => a.name)).toEqual(["Rook", "Scout"]);
      await vi.advanceTimersByTimeAsync(60_000);
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(() => expect(server.state.agents.map((a: { name: string }) => a.name)).toEqual(["Scout"]));
    expect(store.assignable.map((m) => m.name)).toEqual(["Ada", "Scout"]);
    el.remove();
  });

  it.each([
    [1.2 * 1024 ** 3, "1.2 GB of 5 GB used", false],
    [4.5 * 1024 ** 3, "4.5 GB of 5 GB used", true]
  ])("shows how much of the workspace's file storage is used (%d bytes), with a bar only above 80%%", async (used, text, bar) => {
    const { el, rowOf } = await open({}, "workspace", { storage: { used, limit: 5 * 1024 ** 3 } });
    await tick();
    expect(rowOf("Files").textContent).toContain(text);
    expect(!!rowOf("Files").querySelector("[role=progressbar]")).toBe(bar);
    el.remove();
  });

  describe("leaving the workspace", () => {
    const owner = { id: "m1", role: "owner", user_id: "u1", name: "Ada", email_address: "ada@example.com", you: false, created_at: "2026-11-01T10:00:00Z" };
    const bo = { id: "m2", role: "member", user_id: "u2", name: "Bo", email_address: "bo@example.com", you: true, created_at: "2026-11-02T10:00:00Z" };
    const dialogButton = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent === text)!;

    it("is offered to a member other than the owner, asks first, and leaves", async () => {
      const { server, store, el, rowOf } = await open({}, "workspace", { members: [owner, bo] });
      await tick();
      leaveButton(el)!.click();
      await vi.waitFor(() => expect(document.querySelector("[role=dialog]")?.textContent).toContain("Leave Personal?"));
      dialogButton("Leave").click();
      await vi.waitFor(() => expect(store.accountId).toBeNull());
      expect(server.state.requests.filter((r) => r.path === "/settings/membership").map((r) => r.method)).toEqual(["DELETE"]);
      el.remove();
    });

    it("is not offered to the owner", async () => {
      const { el } = await open({}, "workspace");
      await tick();
      expect([...el.querySelectorAll("button")].some((b) => b.textContent === "Delete workspace")).toBe(true);
      expect(leaveButton(el)).toBeUndefined();
      el.remove();
    });

    it("goes ahead with a damaged file, once the question said it is deleted", async () => {
      const { store, el } = await openWithDamaged("workspace", { members: [owner, bo] });
      leaveButton(el)!.click();
      await vi.waitFor(() => expect(document.querySelector("[role=dialog]")?.textContent).toContain("1 file that hasn't uploaded yet is damaged, so it's deleted too."));
      dialogButton("Leave").click();
      await vi.waitFor(() => expect(store.accountId).toBeNull());
      await vi.waitFor(() => expect(device.stored("aquamarine_uploads")).toBe("[[]]"));
      el.remove();
    });

    it("waits until unsent changes have gone, since leaving would drop them", async () => {
      const { server, store, el, rowOf } = await open({}, "workspace", { members: [owner, bo] });
      await tick();
      server.state.down = true;
      await store.capture("Call mum");
      server.state.down = false;
      server.state.refuse = 503;
      leaveButton(el)!.click();
      await vi.waitFor(() => expect(document.querySelector("[role=dialog]")).not.toBeNull());
      dialogButton("Leave").click();
      await vi.waitFor(() => expect(document.body.textContent).toContain("1 change hasn't synced yet. Try again once it has."));
      expect(server.state.requests.some((r) => r.path === "/settings/membership")).toBe(false);
      expect(store.accountId).toBe("a1");
      server.state.refuse = false;
      store.stop();
      el.remove();
    });
  });

  describe("deleting the account", () => {
    const dialog = () => document.querySelector<HTMLElement>("[role=dialog]");
    const dialogButton = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent === text)!;
    const typeCode = (value: string) => type(dialog()!.querySelector<HTMLInputElement>("input")!, value);
    async function codeAsked(options: Record<string, unknown> = {}) {
      const opened = await open({}, "sign-in-and-devices", options);
      await tick();
      opened.button("Delete my account").click();
      await vi.waitFor(() => expect(dialog()?.textContent).toContain("Delete your account?"));
      dialogButton("Email me a code").click();
      await vi.waitFor(() => expect(dialog()?.textContent).toContain("Code sent to ada@example.com"));
      return opened;
    }
    const deletes = (server: ReturnType<typeof fakeServer>) => server.state.requests.filter((r) => r.method === "DELETE" && r.path === "/profile").map((r) => r.body);

    it("confirms with the emailed code and its token, then signs this device out", async () => {
      const { server, store, el } = await codeAsked();
      expect(server.state.requests.filter((r) => r.path === "/session/code").map((r) => r.body)).toEqual([{ email_address: "ada@example.com" }]);
      typeCode("WRONG123");
      dialogButton("Delete account").click();
      await vi.waitFor(() => expect(dialog()?.textContent).toContain("That code is not right. Check it and try again."));
      typeCode(SIGN_IN_CODE);
      dialogButton("Delete account").click();
      await vi.waitFor(() => expect(store.signedIn).toBe(false));
      expect(deletes(server)).toEqual([{ code: "WRONG123", pending: "pending-1" }, { code: SIGN_IN_CODE, pending: "pending-1" }]);
      expect(dialog()).toBeNull();
      el.remove();
    });

    it("goes ahead with a damaged file, once the dialog said it is deleted", async () => {
      const { store, el, button } = await openWithDamaged("sign-in-and-devices");
      button("Delete my account").click();
      await vi.waitFor(() => expect(dialog()?.textContent).toContain("1 file that hasn't uploaded yet is damaged, so it's deleted too."));
      dialogButton("Email me a code").click();
      await vi.waitFor(() => expect(dialog()?.textContent).toContain("Code sent to ada@example.com"));
      typeCode(SIGN_IN_CODE);
      dialogButton("Delete account").click();
      await vi.waitFor(() => expect(store.signedIn).toBe(false));
      el.remove();
    });

    it("says why it is refused while the person owns a workspace with other members, and stays open", async () => {
      const bo = { id: "m2", role: "member", user_id: "u2", name: "Bo", email_address: "bo@example.com", you: false, created_at: "2026-11-02T10:00:00Z" };
      const ada = { id: "m1", role: "owner", user_id: "u1", name: "Ada", email_address: "ada@example.com", you: true, created_at: "2026-11-01T10:00:00Z" };
      const { store, el } = await codeAsked({ members: [ada, bo] });
      typeCode(SIGN_IN_CODE);
      dialogButton("Delete account").click();
      await vi.waitFor(() => expect(dialog()?.textContent).toContain("You own Personal, which has other members. Remove them or delete that workspace first."));
      expect(store.signedIn).toBe(true);
      dialogButton("Cancel").click();
      store.stop();
      el.remove();
    });

    it("names the published pages that go offline, and takes them offline with the same code on the second press", async () => {
      const pages = [{ id: "p1", title: "Recipes", icon: null, updated_at: "2026-11-01T10:00:00Z", publication: { live: true, path: "/p/recipes" } }];
      const { server, store, el } = await codeAsked({ pages });
      typeCode(SIGN_IN_CODE);
      dialogButton("Delete account").click();
      await vi.waitFor(() => expect(dialog()?.textContent).toContain("1 published page goes offline permanently: https://s/p/recipes."));
      expect(store.signedIn).toBe(true);
      dialogButton("Delete account").click();
      await vi.waitFor(() => expect(store.signedIn).toBe(false));
      expect(deletes(server)).toEqual([{ code: SIGN_IN_CODE, pending: "pending-1" }, { code: SIGN_IN_CODE, pending: "pending-1", confirm_takedown: true }]);
      el.remove();
    });

    it("accepts the link from an earlier email when the first code request is refused, and no typed code", async () => {
      const opened = await open({}, "sign-in-and-devices");
      const { server, store, el } = opened;
      await tick();
      // A code asked for earlier, from the sign-in screen.
      server.state.codes.push({ email: "ada@example.com", pending: "elsewhere", proof: "proof-earlier", wrong: 0, used: false });
      server.state.codeRefusal = "many";
      opened.button("Delete my account").click();
      await vi.waitFor(() => expect(dialog()?.textContent).toContain("Delete your account?"));
      dialogButton("Email me a code").click();
      await vi.waitFor(() => expect(dialog()?.textContent).toContain("Link from the email"));
      expect(dialog()?.querySelector("[role=alert]")?.textContent).toBe(CODE_REFUSALS.many);
      typeCode(SIGN_IN_CODE);
      dialogButton("Delete account").click();
      await vi.waitFor(() => expect(dialog()?.textContent).toContain("Paste the link from the email, not the code."));
      expect(deletes(server)).toEqual([]);
      typeCode(`https://other/session/magic_link/${SIGN_IN_CODE}?email=ada%40example.com&proof=proof-earlier`);
      dialogButton("Delete account").click();
      await vi.waitFor(() => expect(dialog()?.textContent).toContain("That link is for another server."));
      expect(deletes(server)).toEqual([]);
      typeCode(`https://s/session/magic_link/${SIGN_IN_CODE}?email=ada%40example.com&proof=proof-earlier`);
      dialogButton("Delete account").click();
      await vi.waitFor(() => expect(store.signedIn).toBe(false));
      expect(deletes(server)).toEqual([{ code: SIGN_IN_CODE, pending: "proof-earlier" }]);
      el.remove();
    });

    it("says when other members haven't opened a key yet, moves to Cancel, ignores Enter, and goes ahead with the same code only on Delete anyway", async () => {
      const { server, store, el } = await codeAsked({ unopenedKeys: 2 });
      typeCode(SIGN_IN_CODE);
      dialogButton("Delete account").click();
      await vi.waitFor(() => expect(dialog()?.querySelector("p[role=alert]")?.textContent).toBe("2 encrypted collections have a key you shared that other members haven't opened yet. If you go now, they lose access to those collections until someone shares the key again."));
      expect([...dialog()!.querySelectorAll(".form-actions button")].map((b) => b.textContent)).toEqual(["Cancel", "Send a new code", "Delete anyway"]);
      expect(dialogButton("Delete anyway").dataset.variant).toBe("danger-quiet");
      expect(document.activeElement).toBe(dialogButton("Cancel"));
      dialog()!.querySelector("form")!.requestSubmit();
      await tick();
      expect(deletes(server)).toHaveLength(1);
      dialogButton("Delete anyway").click();
      await vi.waitFor(() => expect(store.signedIn).toBe(false));
      expect(deletes(server)).toEqual([{ code: SIGN_IN_CODE, pending: "pending-1" }, { code: SIGN_IN_CODE, pending: "pending-1", confirm_unopened_keys: true }]);
      el.remove();
    });
  });

  describe("leaving keys other members' devices haven't opened", () => {
    const dialogButton = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent === text);
    const warning = "1 encrypted collection has a key you shared that other members haven't opened yet. If you go now, they lose access to that collection until someone shares the key again.";
    const owner = { id: "m1", role: "owner", user_id: "u1", name: "Ada", email_address: "ada@example.com", you: false, created_at: "2026-11-01T10:00:00Z" };
    const bo = { id: "m2", role: "member", user_id: "u2", name: "Bo", email_address: "bo@example.com", you: true, created_at: "2026-11-02T10:00:00Z" };
    const sent = (server: ReturnType<typeof fakeServer>, path: string) => server.state.requests.filter((r) => r.method === "DELETE" && r.path === path).map((r) => r.body);
    // The first dialog asks; the server's 409 then opens a second with its message.
    async function answerWarning(choice: string) {
      await vi.waitFor(() => expect(document.querySelector("[role=dialog]")?.textContent).toContain(warning));
      expect(dialogButton("Cancel")).toBeDefined();
      dialogButton(choice)!.click();
    }

    it("asks again with the server's message before leaving, and Cancel keeps the membership", async () => {
      const { server, store, el, rowOf } = await open({}, "workspace", { members: [owner, bo], unopenedKeys: 1 });
      await tick();
      leaveButton(el)!.click();
      await vi.waitFor(() => expect(dialogButton("Leave")).toBeDefined());
      dialogButton("Leave")!.click();
      await answerWarning("Cancel");
      await tick();
      expect(store.accountId).toBe("a1");
      leaveButton(el)!.click();
      await vi.waitFor(() => expect(dialogButton("Leave")).toBeDefined());
      dialogButton("Leave")!.click();
      await answerWarning("Leave anyway");
      await vi.waitFor(() => expect(store.accountId).toBeNull());
      expect(sent(server, "/settings/membership")).toEqual([{}, {}, { confirm_unopened_keys: true }]);
      el.remove();
    });

    it("asks again with the server's message before an admin removes a member", async () => {
      const ada = { ...owner, you: true };
      const { server, el } = await open({}, "workspace", { members: [ada, { ...bo, you: false }], unopenedKeys: 1 });
      await tick();
      [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Remove")!.click();
      await vi.waitFor(() => expect(dialogButton("Remove")).toBeDefined());
      dialogButton("Remove")!.click();
      await answerWarning("Remove anyway");
      await vi.waitFor(() => expect(el.textContent).not.toContain("bo@example.com"));
      expect(sent(server, "/settings/members/m2")).toEqual([{}, { confirm_unopened_keys: true }]);
      el.remove();
    });
  });

  it("adds a passkey with the server's challenge and sends the credential base64url-encoded", async () => {
    const bytes = (...b: number[]) => new Uint8Array(b).buffer;
    const create = vi.fn(async () => ({
      id: "_-8", rawId: bytes(255, 239), type: "public-key",
      response: { clientDataJSON: bytes(1), attestationObject: bytes(251, 255) }
    }));
    vi.stubGlobal("PublicKeyCredential", class {});
    Object.defineProperty(navigator, "credentials", { value: { create }, configurable: true });
    try {
      const { server, el, button } = await open({}, "sign-in-and-devices");
      await tick();
      button("Add").click();
      await tick(); await tick(); await tick();
      const sent = (create.mock.calls[0] as unknown as [{ publicKey: PublicKeyCredentialCreationOptions }])[0].publicKey;
      expect([...new Uint8Array(sent.challenge as ArrayBuffer)]).toEqual([1, 2, 3]);
      expect(new TextDecoder().decode(sent.user.id as Uint8Array)).toBe("ab12");
      expect([...new Uint8Array(sent.excludeCredentials![0].id as ArrayBuffer)]).toEqual([4, 5, 6]);
      expect(sent).not.toHaveProperty("challenge_token");
      expect(server.state.passkeys[0].credential).toEqual({ id: "_-8", rawId: "_-8", type: "public-key", response: { clientDataJSON: "AQ", attestationObject: "-_8" } });
      expect(el.querySelector<HTMLInputElement>('input[aria-label="Rename passkey Passkey"]')).not.toBeNull();
    } finally {
      vi.unstubAllGlobals();
      delete (navigator as { credentials?: unknown }).credentials;
    }
  });

  it("lists the ways to sign in, disconnects Google in the web app and keeps the last way in", async () => {
    const provider = (linked: boolean, account: string | null, can_disconnect: boolean) => ({ offered: true, linked, account, can_disconnect });
    const signInMethods = { email_address: "sam@example.com", email_codes: false, passkeys: 0, google: provider(true, "sam@gmail.com", true), github: provider(true, "sam", true) };
    // The web app's page carries the browser session's CSRF token.
    const meta = Object.assign(document.createElement("meta"), { name: "csrf-token", content: "csrf-1" });
    document.head.append(meta);
    try {
      const { server, el, rowOf } = await open({}, "sign-in-and-devices", { signInMethods });
      await tick(); await tick();
      const group = [...el.querySelectorAll<HTMLElement>(".group")].find((g) => g.querySelector("h2")?.textContent === "Sign-in methods")!;
      // No emailed codes on this server, so no Email code row.
      expect([...group.querySelectorAll(".row label")].map((l) => l.textContent)).toEqual(["Google", "GitHub"]);
      expect(rowOf("Google").textContent).toContain("sam@gmail.com");

      rowOf("Google").querySelector("button")!.click();
      await tick();
      [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent === "Disconnect")!.click();
      await tick(); await tick(); await tick();
      const sent = server.state.requests.find((r: { method: string; path: string }) => r.method === "DELETE" && r.path === "/session/google");
      expect(sent?.headers).toMatchObject({ "X-CSRF-Token": "csrf-1" });
      expect(sent?.body).toEqual({ return_to: "/a1/app/settings/sign-in-and-devices" });
      expect(rowOf("Google").textContent).toContain("Not connected");

      // GitHub is now the only way in: its Disconnect stays off, with the reason.
      server.state.signInMethods.github = provider(true, "sam", false);
      el.remove();
      const again = await open({}, "sign-in-and-devices", { signInMethods: server.state.signInMethods });
      await tick(); await tick();
      const github = again.rowOf("GitHub");
      expect(github.querySelector("button")!.disabled).toBe(true);
      expect(github.textContent).toContain("Add a passkey or connect Google before you disconnect GitHub.");
      again.el.remove();
    } finally {
      meta.remove();
    }
  });

  it("adds a runner only from a desktop that holds the whole key, showing its token and setup commands once", async () => {
    const runners = [{ id: "r0", name: "Old box", registered: true, approved: false, created_at: "2026-12-01T10:00:00Z", last_used_at: null, runs_workflows: false }];
    const screen = async (whole: boolean) => {
      const server = fakeServer({ runners: [...runners], wholeKey: whole });
      const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
      await store.refresh();
      const keys = keysFor(store);
      vi.spyOn(keys, "ready").mockResolvedValue(undefined as never);
      vi.spyOn(keys, "desktop", "get").mockReturnValue(whole);
      keys.status = { state: "approved", full: whole } as typeof keys.status;
      const el = settingsScreen(store, "sign-in-and-devices").el;
      document.body.append(el);
      await tick(); await tick();
      return { server, el };
    };
    const group = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>(".group")].find((g) => g.querySelector("h2")?.textContent === "Runners")!;
    const buttonIn = (root: ParentNode, text: string) => [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text);

    const browser = await screen(false);
    expect(group(browser.el).textContent).toContain("Old boxWaiting for approval");
    expect(buttonIn(group(browser.el), "Add a runner")).toBeUndefined();
    expect(group(browser.el).querySelector("p.hint")!.textContent).toBe("Add a runner from the desktop app on a computer that holds your whole account key.");
    browser.el.remove();

    const { server, el } = await screen(true);
    buttonIn(group(el), "Add a runner")!.click();
    await tick();
    type(document.querySelector<HTMLInputElement>('input[aria-label="Runner name"]')!, "Home server");
    document.querySelector<HTMLFormElement>('[role="dialog"] form')!.dispatchEvent(new Event("submit", { cancelable: true }));
    await tick(); await tick();
    expect(server.state.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/settings/runners").map((r: { body: unknown }) => r.body)).toEqual([{ name: "Home server" }]);
    const tokens = () => [...document.querySelectorAll('[role="dialog"] .token')].map((t) => t.textContent);
    expect(tokens()).toEqual(["runner-token-r2", "aquamarine-runner init --server https://s", "aquamarine-runner run"]);
    expect(group(el).textContent).toContain("Home serverWaiting to start");

    buttonIn(document.querySelector('[role="dialog"]')!, "Done")!.click();
    await tick();
    buttonIn(group(el), "Add a runner")!.click();
    await tick();
    expect(tokens()).toEqual([]);
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Runner name"]')!.value).toBe("");
    el.remove();
  });

  it("replaces the account key to remove a runner that a desktop approved during its Undo window", async () => {
    const server = fakeServer({ runners: [{ id: "r0", name: "Old box", registered: true, approved: false, created_at: "2026-12-01T10:00:00Z", last_used_at: null, runs_workflows: false }], wholeKey: true });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const keys = keysFor(store);
    vi.spyOn(keys, "ready").mockResolvedValue(undefined as never);
    vi.spyOn(keys, "desktop", "get").mockReturnValue(true);
    keys.status = { state: "approved", full: true } as typeof keys.status;
    const el = settingsScreen(store, "sign-in-and-devices").el;
    document.body.append(el);
    await tick(); await tick();
    const group = [...el.querySelectorAll<HTMLElement>(".group")].find((g) => g.querySelector("h2")?.textContent === "Runners")!;
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      [...group.querySelectorAll("button")].find((b) => b.textContent === "Remove")!.click();
      server.state.runners[0].approved = true;
      await vi.advanceTimersByTimeAsync(60_000);
    } finally {
      vi.useRealTimers();
    }
    await tick(); await tick();
    expect(server.state.requests.filter((r: { method: string }) => r.method === "DELETE")).toEqual([]);
    expect(document.querySelector(".confirm")!.textContent).toContain("replaces the account key");
    [...document.querySelectorAll<HTMLButtonElement>(".confirm button")].find((b) => b.textContent === "Cancel")?.click();
    el.remove();
  });

  it("applies a preset, then overrides and resets one of its tokens", async () => {
    const { store, el, button } = await open({ theme: "system", accent: "teal" }, "appearance");
    const paper = PRESETS.find((p) => p.id === "paper")!;
    button("Paper").click();
    expect(store.preferences.theme).toBe("light");
    expect(store.preferences.accent).toBe("orange");
    expect(store.preferences.theme_tokens).toEqual({ light: paper.tokens });
    expect(button("Paper").getAttribute("aria-pressed")).toBe("true");

    button("Colours and shape").click();
    change(el.querySelector<HTMLInputElement>('input[type="text"][aria-label="Background"]')!, { value: "#000000" });
    expect((store.preferences.theme_tokens as { light: Record<string, string> }).light).toEqual({ ...paper.tokens, bg: "#000000" });
    button("Appearance").click();
    expect(button("Paper").getAttribute("aria-pressed")).toBe("false");

    button("Colours and shape").click();
    button("Reset Background").click();
    expect((store.preferences.theme_tokens as { light: Record<string, string> }).light.bg).toBeUndefined();

    // The dark scheme is edited from here too, and a pair too close to read is named.
    button("Dark").click();
    expect(button("Dark").getAttribute("aria-pressed")).toBe("true");
    change(el.querySelector<HTMLInputElement>('input[type="text"][aria-label="Background"]')!, { value: "#111111" });
    change(el.querySelector<HTMLInputElement>('input[type="text"][aria-label="Text"]')!, { value: "#333333" });
    const tokens = store.preferences.theme_tokens as Record<string, Record<string, string>>;
    expect(tokens.dark).toEqual({ bg: "#111111", ink: "#333333" });
    expect(tokens.light.bg).toBeUndefined();
    expect(el.querySelector(".tokens [role=status]")?.textContent).toContain("Text on Background is 1.5:1");
  });

  it("saves the look under a name, brings it back, exports it and imports a file", async () => {
    const { store, el, button, rowOf } = await open({ theme: "dark", font: "mono", custom_css: ".a { }" }, "appearance/saved-themes");
    type(el.querySelector<HTMLInputElement>('input[aria-label="Theme name"]')!, "Night");
    button("Save current").click();
    expect(Object.keys(store.preferences.themes as object)).toEqual(["Night"]);
    expect(rowOf("Night").querySelector(".hint")!.textContent).toBe("dark · orange");

    button("Appearance").click();
    button("System").click();
    expect(store.preferences.theme).toBe("system");
    button("Saved themes").click();
    rowOf("Night").querySelector<HTMLButtonElement>("button")!.click();
    expect(store.preferences.theme).toBe("dark");
    expect(store.preferences.font).toBe("mono");

    const menu = rowOf("Night").querySelector<HTMLElement>('[aria-label="Night actions"]')!;
    menu.focus();
    fireEvent.keyDown(menu, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 20));
    const item = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === "Export…")!;
    item.focus();
    fireEvent.keyDown(item, { key: "Enter" });
    // Menu items run once the menu has closed, after ui/menu-defer's fallback in jsdom.
    await new Promise((r) => setTimeout(r, 450));
    const [filename, bytes] = vi.mocked(saveFile).mock.calls.at(-1)!;
    expect(filename).toBe("Night.theme.json");
    expect(JSON.parse(new TextDecoder().decode(bytes)).look).toEqual({ theme: "dark", accent: "orange", font: "mono", density: "comfortable", panels: "rounded" });

    const picker = el.querySelector<HTMLInputElement>('input[type="file"]')!;
    const pick = async (name: string, prefs: Record<string, unknown>) => {
      Object.defineProperty(picker, "files", { value: [new File([exportTheme(name, snapshot(prefs))], `${name}.theme.json`)], configurable: true });
      picker.dispatchEvent(new Event("change"));
      await tick();
      await tick();
    };
    await pick("Shared", { theme: "light", accent: "rose", theme_tokens: { light: { radius: "12px" } } });
    expect(store.preferences.theme).toBe("light");
    expect(store.preferences.accent).toBe("rose");
    expect(store.preferences.theme_tokens).toEqual({ light: { radius: "12px" } });
    // A theme without custom CSS keeps the user's own.
    expect(store.preferences.custom_css).toBe(".a { }");
    expect(Object.keys(store.preferences.themes as object).sort()).toEqual(["Night", "Shared"]);

    // A theme that brings custom CSS asks first, and a refusal changes nothing.
    const styled = { theme: "dark", custom_css: "body { background: url(https://example.test/x) }" };
    const answer = async (action: string) => {
      await pick("Styled", styled);
      const ask = document.querySelector<HTMLElement>(".confirm")!;
      expect(ask.textContent).toContain('Import "Styled" with its custom CSS?');
      [...ask.querySelectorAll("button")].find((b) => b.textContent === action)!.click();
      await tick();
      await tick();
    };
    const before = { ...store.preferences };
    await answer("Cancel");
    expect(store.preferences).toEqual(before);
    expect(Object.keys(store.preferences.themes as object)).not.toContain("Styled");
    await answer("Import");
    expect(store.preferences.custom_css).toBe(styled.custom_css);
    expect(store.preferences.theme).toBe("dark");

    // Applying a theme whose CSS differs from the user's asks first.
    const apply = async (action: string) => {
      rowOf("Night").querySelector<HTMLButtonElement>("button")!.click();
      await tick();
      const ask = document.querySelector<HTMLElement>(".confirm")!;
      expect(ask.textContent).toContain('Replace your custom CSS with the CSS of "Night"?');
      [...ask.querySelectorAll("button")].find((b) => b.textContent === action)!.click();
      await tick();
      await tick();
    };
    await apply("Cancel");
    expect(store.preferences.custom_css).toBe(styled.custom_css);
    await apply("Apply");
    expect(store.preferences.custom_css).toBe(".a { }");
  });
});

describe("connections", () => {
  const connection = { status: "connected", connected: true, team_name: null, last_synced_at: null, last_error: null, settings: {} };
  const connections = () => [
    { provider: "google_calendar", name: "Google Calendar", summary: "", configured: true, settings: [], connection },
    { provider: "outlook_calendar", name: "Outlook Calendar", summary: "", configured: false, settings: [], connection: null },
    { provider: "github", name: "GitHub", summary: "", configured: true, settings: [], connection }
  ];
  const connectionRequests = (server: ReturnType<typeof fakeServer>) =>
    server.state.requests.filter((r) => r.path.startsWith("/settings/connections")).map((r) => `${r.method} ${r.path}`);

  it("lists the calendar providers and syncs a connected one, then re-reads the list and the calendar", async () => {
    const server = fakeServer({ connections: connections() });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const el = document.body.appendChild(document.createElement("div"));
    const onSynced = vi.fn();
    const dispose = render(() => <CalendarSources store={store} onSynced={onSynced} />, el);
    await tick();
    expect(el.textContent).toContain("Google Calendar");
    expect(el.textContent).toContain("Not set up on this server");
    expect(el.textContent).not.toContain("GitHub");
    const sync = [...el.querySelectorAll("button")].filter((b) => b.textContent === "Sync now");
    expect(sync).toHaveLength(1);

    sync[0].click();
    await tick(); await tick();
    expect(connectionRequests(server))
      .toEqual(["GET /settings/connections", "POST /settings/connections/google_calendar/sync", "GET /settings/connections"]);
    expect(onSynced).toHaveBeenCalledOnce();
    dispose();
    el.remove();
  });

  it("offers Sync now to the owner and admins only", async () => {
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeServer({ connections: connections(), role: "member" }).fetch });
    await store.refresh();
    for (const view of [() => <CalendarSources store={store} />, () => <IntegrationPage store={store} id="google_calendar" />]) {
      const el = document.body.appendChild(document.createElement("div"));
      const dispose = render(view, el);
      await tick(); await tick();
      expect(el.textContent).toContain("Not synced yet.");
      expect(el.textContent).not.toContain("Sync now");
      dispose();
      el.remove();
    }
  });

  it("shows Sync every only once something is connected", async () => {
    const shown = async (list: ReturnType<typeof connections>) => {
      const server = fakeServer({ connections: list });
      const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
      const el = document.body.appendChild(document.createElement("div"));
      const dispose = render(() => <Integrations store={store} open={() => {}} />, el);
      await tick();
      const text = el.textContent;
      dispose();
      el.remove();
      return text?.includes("Sync every");
    };
    expect(await shown(connections().map((p) => ({ ...p, connection: null })))).toBe(false);
    expect(await shown(connections())).toBe(true);
  });

  it("re-reads the list each time the window gets focus back after Connect", async () => {
    const slack = { provider: "slack", name: "Slack", summary: "", configured: true, settings: [], connection: null };
    const server = fakeServer({ connections: [...connections(), slack] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    // Only the owner and admins connect the workspace's.
    await store.refresh();
    const el = document.body.appendChild(document.createElement("div"));
    const dispose = render(() => <Integrations store={store} open={() => {}} />, el);
    await tick();
    [...el.querySelectorAll("button")].find((b) => b.textContent === "Connect")!.click();
    await tick(); await tick();
    window.dispatchEvent(new Event("focus"));
    await tick();
    window.dispatchEvent(new Event("focus"));
    await tick();
    expect(connectionRequests(server).filter((r) => r === "GET /settings/connections")).toHaveLength(3);
    dispose();
    window.dispatchEvent(new Event("focus"));
    await tick();
    expect(connectionRequests(server).filter((r) => r === "GET /settings/connections")).toHaveLength(3);
    el.remove();
  });
});

describe("settings lists", () => {
  it("lists an extension token with the device tokens, so it can be signed out", async () => {
    const extension = { id: "d2", kind: "extension", name: null, user_agent: null, ip_address: null, last_used_at: null, created_at: "2026-11-02T10:00:00Z", current: false };
    const { el, rowOf } = await open({}, "sign-in-and-devices", { devices: [{ id: "d1", kind: "device", name: "This desktop", user_agent: null, ip_address: null, last_used_at: null, created_at: "2026-11-01T10:00:00Z", current: true }, extension] });
    await tick();
    expect([...rowOf("Extension").querySelectorAll("button")].map((b) => b.textContent)).toContain("Sign out");
    el.remove();
  });

  it("shows a webhook's last answer", async () => {
    const webhook = { id: "w1", url: "https://hooks.test/a", events: ["task.created"], enabled: true, last_delivered_at: new Date().toISOString(), last_status: 500, created_at: "2026-11-01T10:00:00Z" };
    const { el, rowOf } = await open({}, "integrations/webhooks", { webhooks: [webhook] });
    await tick();
    expect(rowOf("https://hooks.test/a").querySelector(".hint")!.textContent).toBe("task.created. Last answer 500, just now");
    el.remove();
  });

  it("puts the old name back in the tag field when a rename is refused", async () => {
    const { el, server } = await open({}, "tags", { tasks: [{ id: "t1", title: "Plan", status: "inbox", position: 1, tags: ["work"] }] });
    await tick();
    server.state.refuse = true;
    openTag(el, "work");
    const field = el.querySelector<HTMLInputElement>('input[aria-label="Rename #work"]')!;
    change(field, { value: "job" });
    await tick(); await tick();
    expect(field.value).toBe("work");
    expect(document.querySelector("#note button")).toBeNull();
    el.remove();
  });

  it("offers Try again when a tag rename or delete met another change, and sends it once more", async () => {
    const { el, server } = await open({}, "tags", { tasks: [{ id: "t1", title: "Plan", status: "inbox", position: 1, tags: ["work", "home"] }] });
    await tick();
    const noteButton = () => document.querySelector<HTMLButtonElement>("#note button");
    server.state.deadlocks = 1;
    openTag(el, "work");
    change(el.querySelector<HTMLInputElement>('input[aria-label="Rename #work"]')!, { value: "job" });
    await vi.waitFor(() => expect(document.querySelector("#note")!.textContent).toContain("The tag or a record that uses it changed meanwhile. Try again."));
    expect(noteButton()!.textContent).toBe("Try again");
    noteButton()!.click();
    await vi.waitFor(() => expect(tagNames(el)).toContain("job"));
    expect(server.state.tasks[0].tags).toEqual(["job", "home"]);

    server.state.deadlocks = 1;
    openTag(el, "home");
    [...el.querySelectorAll<HTMLButtonElement>(".tag-edit button")].find((b) => b.textContent === "Delete")!.click();
    await vi.waitFor(() => expect(document.querySelector(".confirm")).not.toBeNull());
    [...document.querySelectorAll<HTMLButtonElement>(".confirm button")].find((b) => b.textContent === "Delete")!.click();
    await vi.waitFor(() => expect(server.state.requests.some((r) => r.method === "DELETE")).toBe(true));
    await tick();
    expect(noteButton()!.textContent).toBe("Try again");
    expect(el.querySelector('input[aria-label="Rename #home"]')).not.toBeNull();
    noteButton()!.click();
    await vi.waitFor(() => expect(tagNames(el)).not.toContain("home"));
    expect(server.state.tasks[0].tags).toEqual(["job"]);
    expect(server.state.requests.filter((r) => r.path.startsWith("/settings/tags/")).map((r) => `${r.method} ${r.path}`)).toEqual([
      "PATCH /settings/tags/work", "PATCH /settings/tags/work", "DELETE /settings/tags/home", "DELETE /settings/tags/home"
    ]);
    el.remove();
  });

  it("shows eight entries a page and pages through the rest", async () => {
    const tags = Array.from({ length: 10 }, (_, i) => `tag${i}`);
    const { el, button } = await open({}, "tags", { tasks: tags.map((t, i) => ({ id: `t${i}`, title: t, status: "inbox", position: i, tags: [t] })) });
    await tick();
    const names = () => tagNames(el);
    const range = () => el.querySelector(".pager-range")!.textContent;
    expect(names()).toEqual(tags.slice(0, 8));
    expect(range()).toBe("1–8 of 10");
    expect(button("Previous page").disabled).toBe(true);
    button("Next page").click();
    expect(names()).toEqual(tags.slice(8));
    expect(range()).toBe("9–10 of 10");
    expect(button("Next page").disabled).toBe(true);
    el.remove();
  });
});
