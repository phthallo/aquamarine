// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { App, screenFor } from "../src/app";
import { navigateTo } from "../src/platform";

vi.mock("../src/platform", async (original) => ({ ...(await original<object>()), navigateTo: vi.fn() }));
import { SidebarNav } from "../src/screens/sidebar";
import { PRESETS } from "../src/theme";

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

// jsdom has no ResizeObserver; the calendar a tab can open makes one.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

function button(root: HTMLElement, text: string) {
  const found = [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
  if (!found) throw new Error(`no button "${text}"`);
  return found;
}

// The step's own heading; the app preview beside it has headings of its own.
const heading = (root: HTMLElement) => root.querySelector(".gate-main h1")?.textContent;

function type(root: HTMLElement, label: string, value: string) {
  const input = [...root.querySelectorAll("label")].find((l) => l.textContent === label)?.control as HTMLInputElement;
  fireEvent.input(input, { target: { value } });
  return input;
}

afterEach(() => {
  cleanup();
  document.getElementById("note")?.remove();
  location.hash = "";
  localStorage.removeItem("today:view");
});

describe("app", () => {
  it("walks from the server address through an email code to the workspace", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({}), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);

    expect(container.textContent).toContain("Connect to your server");
    type(container, "Server", "not a url");
    fireEvent.click(button(container, "Continue"));
    await wait();
    expect(container.textContent).toContain("starting with https://");

    type(container, "Server", "https://s");
    fireEvent.click(button(container, "Continue"));
    await wait();
    expect(container.textContent).toContain("Sign in with GitHub");

    fireEvent.click(button(container, "Sign in with email"));
    type(container, "Email", "sam@example.com");
    fireEvent.click(button(container, "Send code"));
    await wait();
    expect(container.textContent).toContain("Code sent to sam@example.com");

    type(container, "Code", "000000");
    fireEvent.click(button(container, "Sign in"));
    await wait();
    expect(container.querySelector(".error")?.textContent).toBe("That code is wrong");
    expect(store.signedIn).toBe(false);

    type(container, "Code", "123456");
    fireEvent.click(button(container, "Sign in"));
    await wait(50);
    expect(store.accountId).toBe("a1");
    expect(container.querySelector(".side .workspace .name")?.textContent).toBe("Personal");
    expect(container.querySelector(".side nav a[aria-current=page]")?.textContent).toContain("Today");
    store.stop();
  });

  it("signs a new user in through GitHub in the browser and asks for their name and the workspace's", async () => {
    const server = fakeServer({ newUser: true, signIn: { email: false }, githubReady: 0 });
    const store = new Store(memoryStorage({ server: "https://s" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await wait();
    expect(container.textContent).toContain("Finish signing in with GitHub in your browser");
    expect(server.state.requests.find((r) => r.path === "/session/github/web")?.body).toEqual({ device_name: "Desktop app" });
    // The first poll comes after the poll interval.
    await wait(3100);
    expect(server.state.requests.filter((r) => r.path === "/session/github/web/token").map((r) => r.body)).toEqual([{ code: "web-code" }]);
    expect(heading(container)).toBe("Name your workspace");

    fireEvent.click(button(container, "Create workspace"));
    expect(container.querySelector(".gate-main")?.textContent).toContain("Enter your name.");
    expect(server.state.requests.some((r) => r.path === "/profile")).toBe(false);

    type(container, "Your name", "Sam");
    fireEvent.click(button(container, "Work"));
    fireEvent.click(button(container, "Create workspace"));
    await wait(50);
    expect(server.state.requests.find((r) => r.path === "/profile")?.body).toMatchObject({ name: "Sam", workspace: "Work" });
    expect(container.querySelector(".side .workspace .name")?.textContent).toBe("Work");
    store.stop();
  }, 10000);

  it("falls back to GitHub's device code on request", async () => {
    const server = fakeServer({ newUser: true, signIn: { email: false }, githubReady: 0 });
    const store = new Store(memoryStorage({ server: "https://s" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await wait();
    fireEvent.click(button(container, "Use a code instead"));
    await wait();
    expect(container.querySelector(".code")?.textContent).toBe("ABCD-1234");
    // The device code's one second interval plus the second the client adds.
    await wait(2100);
    expect(heading(container)).toBe("Name your workspace");
    // The abandoned browser sign-in is never polled.
    expect(server.state.requests.some((r) => r.path === "/session/github/web/token")).toBe(false);
    store.stop();
  });

  it("resumes onboarding at the step another device reached, with its answers", async () => {
    const server = fakeServer({ onboarded: false });
    server.state.onboardingStep = "look";
    server.state.onboardingAnswers = { uses: ["study"], hours: "evenings" };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    expect(heading(container)).toBe("Look");
    fireEvent.click(button(container, "Next"));
    await wait();
    expect(heading(container)).toBe("Projects");
    expect([...container.querySelectorAll<HTMLInputElement>("input[aria-label^='Project']")].map((i) => i.value)).toEqual(["Study"]);
    // The preview shows the sample content the server makes for study.
    expect(container.querySelector(".app-preview")?.textContent).toContain("Plan a study session");
    expect(server.state.onboardingStep).toBe("first");
    expect(store.needsOnboarding).toBe(true);
    fireEvent.click(button(container, "Back"));
    fireEvent.click(button(container, "Back"));
    const checked = (text: string) => [...container.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(text))!.querySelector("input")!.checked;
    expect(checked("Study")).toBe(true);
    expect(checked("Evenings")).toBe(true);
    store.stop();
  });

  it("saves a preset picked on the Look step without the accent, which that step does not take", async () => {
    const server = fakeServer({ onboarded: false });
    server.state.onboardingStep = "look";
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    container.querySelector<HTMLButtonElement>('[role=group][aria-label="Colours"] button')!.click();
    await wait();
    const look = server.state.requests.filter((r) => r.path === "/onboarding" && r.method === "PATCH").at(-1)!.body;
    expect(look.step).toBe("look");
    expect(look.preferences).toHaveProperty("theme");
    expect(look.preferences).not.toHaveProperty("accent");
    store.stop();
  });

  it("shows an onboarding load failure with Try again instead of loading forever", async () => {
    const server = fakeServer({ onboarded: false });
    let failing = true;
    const fetch = (url: RequestInfo | URL, init?: RequestInit) =>
      failing && new URL(String(url)).pathname.endsWith("/onboarding") && (init?.method ?? "GET") === "GET"
        ? Promise.resolve(new Response(JSON.stringify({ error: "Server error" }), { status: 500, headers: { "Content-Type": "application/json" } }))
        : server.fetch(String(url), init);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    expect(container.querySelector(".onboarding .error")?.textContent).toBeTruthy();
    expect(container.querySelector(".onboarding .spinner")).toBeNull();
    button(container, "Sign out");

    failing = false;
    fireEvent.click(button(container, "Try again"));
    await wait();
    expect(container.querySelector(".onboarding .error")).toBeNull();
    button(container, "Next");
    store.stop();
  });

  it("walks a new workspace through onboarding before the shell", async () => {
    const server = fakeServer({ onboarded: false });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    expect(heading(container)).toBe("Welcome, Ada");
    expect(container.querySelector("input[type=time]")).toBeNull();
    fireEvent.click(button(container, "Change days, time zone or week start"));
    fireEvent.click(button(container, "12-hour"));
    expect(button(container, "12-hour").getAttribute("aria-pressed")).toBe("true");
    // The hour choices switch to the new clock.
    expect(container.textContent).toContain("Weekdays9:00 am–5:00 pm");

    fireEvent.click(button(container, "Next"));
    await wait();
    const workday = server.state.requests.find((r) => r.path === "/onboarding" && r.body.step === "workday")?.body;
    expect(workday.step).toBe("workday");
    expect(workday.preferences.time_format).toBe("12h");
    expect(heading(container)).toBe("Look");

    expect(container.querySelector(".swatch")).toBeNull();
    fireEvent.click(button(container, "Dark"));
    await wait();
    expect(store.pref("theme")).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(button(container, "Default Dark").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(button(container, "Catppuccin Mocha"));
    await wait();
    fireEvent.click(button(container, "Light"));
    await wait();
    const look = server.state.requests.filter((r) => r.path === "/onboarding" && r.method === "PATCH").at(-1)!.body;
    expect(look.preferences).toEqual({ theme: "light", accent: "orange", theme_tokens: { light: PRESETS.find((p) => p.id === "catppuccin-latte")!.tokens }, theme_style: "" });

    fireEvent.click(button(container, "Next"));
    fireEvent.click(button(container, "Add project"));
    const first = container.querySelector<HTMLInputElement>("input[aria-label='Project 1']")!;
    fireEvent.input(first, { target: { value: "Work" } });
    fireEvent.click(button(container, "Open Today"));
    await wait(50);
    const finish = server.state.requests.filter((r) => r.path === "/onboarding" && r.method === "PATCH").at(-1)!.body;
    expect(finish).toEqual({ step: "first", projects: ["Work"], starter: true, answers: { uses: [], hours: null } });
    expect(container.querySelector(".side .workspace .name")?.textContent).toBe("Personal");
    expect(store.projects.get("pr1")?.name).toBe("Work");
    store.stop();
  });

  it("pre-fills onboarding from what the workspace is for and lands on Today with it", async () => {
    const server = fakeServer({ onboarded: false });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    const choose = (text: string) => fireEvent.click([...container.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(text))!.querySelector("input")!);
    const checked = (text: string) => [...container.querySelectorAll("label")].find((l) => l.textContent?.trim() === text)!.querySelector("input")!.checked;
    const projectNames = () => [...container.querySelectorAll<HTMLInputElement>("input[aria-label^='Project']")].map((i) => i.value);

    choose("Study");
    choose("Writing and notes");
    choose("Evenings");
    fireEvent.click(button(container, "Change days, time zone or week start"));
    expect((container.querySelector("input[type=time]") as HTMLInputElement).value).toBe("18:00");
    expect(checked("Sun")).toBe(true);
    choose("Personal life");
    fireEvent.click(button(container, "Next"));
    await wait();
    expect(server.state.onboardingAnswers).toEqual({ uses: ["study", "personal", "writing"], hours: "evenings" });
    expect(server.state.requests.find((r) => r.path === "/onboarding" && r.body.step === "workday")?.body.preferences)
      .toMatchObject({ work_start: "18:00", work_end: "22:00", work_days: ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] });
    fireEvent.click(button(container, "Next"));
    expect(projectNames()).toEqual(["Study", "Home", "Health", "Writing"]);
    expect(container.querySelector<HTMLInputElement>(".onb-starter input")!.checked).toBe(true);

    // Each suggestion can be edited or removed.
    fireEvent.input(container.querySelector("input[aria-label='Project 1']")!, { target: { value: "Thesis" } });
    fireEvent.click(container.querySelector("button[aria-label='Remove Health']")!);
    fireEvent.click(container.querySelector(".onb-starter input")!);
    // Without sample content the preview has no sample notes.
    expect(container.querySelector(".app-preview .tree")?.textContent).not.toContain("Start here");
    fireEvent.click(button(container, "Open Today"));
    await wait(50);

    const answers = { uses: ["study", "personal", "writing"], hours: "evenings" };
    expect(server.state.requests.filter((r) => r.path === "/onboarding").at(-1)!.body).toEqual({ step: "first", projects: ["Thesis", "Home", "Writing"], starter: false, answers });
    expect(location.hash).toBe("#/today");
    expect(container.querySelector(".today-timeline")).not.toBeNull();
    store.stop();
  });

  it("skips onboarding without creating anything", async () => {
    const server = fakeServer({ onboarded: false });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    fireEvent.click([...container.querySelectorAll("label")].find((l) => l.textContent?.trim() === "Work")!.querySelector("input")!);
    fireEvent.click(button(container, "Skip setup and go to Today"));
    await wait(50);
    expect(server.state.requests.filter((r) => r.path === "/onboarding" && r.method === "PATCH").map((r) => r.body))
      .toEqual([{ step: "first", projects: [], starter: false, answers: { uses: ["work"], hours: null } }]);
    expect(server.state.requests.some((r) => r.path === "/me" && r.method === "PATCH")).toBe(false);
    expect(store.needsOnboarding).toBe(false);
    expect(container.querySelector(".side nav a[aria-current=page]")?.textContent).toContain("Today");
    store.stop();
  });

  it("returns to the first step when its background save is refused", async () => {
    const server = fakeServer({ onboarded: false });
    const fetch = (url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "PATCH" && String(init.body).includes("\"step\":\"workday\"")
        ? Promise.resolve(new Response(JSON.stringify({ error: "Work end must be after work start" }), { status: 422, headers: { "Content-Type": "application/json" } }))
        : server.fetch(String(url), init);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    fireEvent.click(button(container, "Next"));
    expect(heading(container)).toBe("Look");
    await wait();
    expect(heading(container)).toBe("Welcome, Ada");
    expect(container.querySelector(".onboarding [role=alert]")?.textContent).toBe("Work end must be after work start");
    store.stop();
  });

  it("opens the workspace menu and the palette from the shell", async () => {
    const server = fakeServer({
      tasks: [
        { id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: [] },
        { id: "t2", title: "Home insurance", status: "done", position: 2, tags: [] }
      ]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    fireEvent.click(container.querySelector(".side .workspace")!);
    await wait();
    const menu = document.querySelector("[role=dialog]");
    expect(menu?.querySelector("[aria-current=true]")?.textContent).toContain("Personal");
    fireEvent.click(button(menu as HTMLElement, "Close"));
    // Kobalte unmounts the dialog after its exit animation, which jsdom never runs.
    const end = new Event("animationend");
    Object.defineProperty(end, "animationName", { value: "" });
    menu!.dispatchEvent(end);
    await wait();
    expect(document.querySelector("[role=dialog]")).toBeNull();

    fireEvent.keyDown(document, { key: "k", altKey: true });
    await wait();
    const palette = document.querySelector(".palette");
    expect(palette).not.toBeNull();
    fireEvent.input(palette!.querySelector("input")!, { target: { value: "hom" } });
    // The last row hands the query to the full search.
    const rows = () => [...palette!.querySelectorAll("li")].map((li) => li.textContent).slice(0, -1);
    expect(rows()).toEqual(["HomeNote"]);
    // Few local matches: the server's search adds what the store does not hold, without repeating the page.
    await wait(300);
    expect(rows()).toEqual(["HomeNote", "●Home insuranceDone"]);
    store.stop();
  });

  it("moves through list rows with the keyboard, checks one off and focuses on another", async () => {
    const server = fakeServer({
      tasks: [
        { id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: [] },
        { id: "t2", title: "Call the bank", status: "inbox", position: 2, tags: [] }
      ]
    });
    location.hash = "#/tasks/list";
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    render(() => <App store={store} />);
    await store.refresh();
    await wait();
    const focused = () => (document.activeElement as HTMLElement).querySelector(".open-task")?.textContent;

    fireEvent.keyDown(document.activeElement || document.body, { key: "ArrowDown" });
    expect(focused()).toBe("Buy milk");
    fireEvent.keyDown(document.activeElement!, { key: "j" });
    expect(focused()).toBe("Call the bank");
    fireEvent.keyDown(document.activeElement!, { key: "k" });
    expect(focused()).toBe("Buy milk");

    fireEvent.keyDown(document.activeElement!, { key: "x" });
    expect(store.tasks.get("t1")!.status).toBe("done");

    fireEvent.keyDown(document.activeElement!, { key: "j" });
    fireEvent.keyDown(document.activeElement!, { key: "f" });
    await wait();
    expect(store.runningFocus?.task_id).toBe("t2");
    expect(location.hash).toBe("#/focus");
    store.stop();
  });

  it("binds Alt+1 to 4, Alt+N and ? in the web app, where the browser keeps Ctrl+digit", async () => {
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: fakeServer({}).fetch });
    render(() => <App store={store} />);
    await store.refresh();
    await wait();
    const press = (init: KeyboardEventInit) => document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    press({ key: "2", code: "Digit2", ctrlKey: true });
    await wait();
    expect(location.hash).toBe("#/today");
    press({ key: "2", code: "Digit2", altKey: true });
    await wait();
    expect(location.hash).toBe("#/calendar");
    press({ key: "1", code: "Digit1", altKey: true });
    await wait();
    expect(location.hash).toBe("#/today");

    press({ key: "?", code: "Slash", shiftKey: true });
    await wait();
    const list = document.querySelector("[role=dialog]")!;
    expect(list.textContent).toContain("Keyboard shortcuts");
    expect(list.textContent).toContain("Alt+1");
    expect(list.textContent).toContain("Alt+N");
    store.stop();
  });

  it("sends the web app to the server's sign-in page on sign-out, set to come back to the same screen", async () => {
    history.replaceState(null, "", "/a1/app");
    try {
      expect(screenFor(new Store(memoryStorage({ server: location.origin, account: "a1" })))).toBe("redirect");
      const store = new Store(memoryStorage({ server: location.origin, token: "tok", account: "a1", signin_github: "true" }), { fetch: fakeServer({}).fetch });
      render(() => <App store={store} />);
      await store.refresh();
      await wait();
      location.hash = "#/calendar";
      await wait();
      await store.signOut();
      await wait();
      expect(navigateTo).toHaveBeenCalledWith(`/session/new?return_to=${encodeURIComponent("/a1/app/calendar")}`);
      // Served from elsewhere, as in development, the app signs in itself.
      const elsewhere = new Store(memoryStorage({ server: "https://s", account: "a1" }), { fetch: fakeServer({}).fetch });
      expect(screenFor(elsewhere)).toBe("signin");
    } finally {
      history.replaceState(null, "", "/");
      sessionStorage.clear();
    }
  });

  it("keeps the server's page address when it sets the route, so a reload finds the page", async () => {
    // routes/web_app.rs serves /<workspace>/app with <base href="/client/">.
    const base = document.createElement("base");
    base.href = "/client/";
    document.head.append(base);
    history.replaceState(null, "", "/a1/app");
    try {
      const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: fakeServer({}).fetch });
      render(() => <App store={store} />);
      await store.refresh();
      await wait();
      expect(location.pathname).toBe("/a1/app");
      expect(location.hash).toBe("#/today");
      store.stop();
    } finally {
      base.remove();
      history.replaceState(null, "", "/");
    }
  });

  it("opens in the current tab on a click and in a new tab on a double click, unless turned off", async () => {
    localStorage.setItem("today:view", "cards");
    const server = fakeServer({ preferences: { double_click_ms: 150 } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    const tabs = () => [...container.querySelectorAll(".tab-list [role=tab]")].map((t) => `${t.getAttribute("aria-selected") === "true" ? "*" : ""}${t.textContent}`);
    const tab = (name: string) => [...container.querySelectorAll<HTMLElement>(".tab-list [role=tab]")].find((t) => t.textContent === name)!;
    const link = (route: string) => container.querySelector<HTMLElement>(`.side nav a[href="#/${route}"]`)!;
    const click = (el: HTMLElement, detail: number) => fireEvent.click(el, { detail, button: 0 });
    const settle = () => wait(200);

    click(link("tasks"), 1);
    await wait();
    expect(tabs()).toEqual(["*Today"]);
    await settle();
    expect(tabs()).toEqual(["*Lists"]);

    click(link("calendar"), 1);
    // The second press would otherwise select the link's text.
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 2, button: 0 });
    link("calendar").dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    click(link("calendar"), 2);
    await settle();
    expect(tabs()).toEqual(["Lists", "*Calendar"]);

    // A second click after the wait ran is not a double click.
    click(link("pages"), 1);
    await settle();
    click(link("pages"), 2);
    await settle();
    expect(tabs()).toEqual(["Lists", "*Notes"]);

    // Switching tabs during the wait opens the link in the tab it was clicked from.
    click(link("calendar"), 1);
    click(tab("Lists"), 1);
    await settle();
    expect(tabs()).toEqual(["*Lists", "Calendar"]);

    // Enter on a focused link is a click with detail 0 and opens at once.
    click(link("today"), 0);
    await wait();
    expect(tabs()).toEqual(["*Today", "Calendar"]);

    // A button that opens a filtered list retargets the current tab too.
    const left = button(container, "0Left today");
    click(left, 1);
    await settle();
    expect(tabs()).toHaveLength(2);
    expect(tabs()[1]).toBe("Calendar");
    expect(location.hash).toBe("#/tasks/list");

    await store.updatePreferences({ double_click_new_tab: false });
    click(link("tasks"), 1);
    click(link("tasks"), 2);
    await wait();
    expect(tabs()).toEqual(["*Lists", "Calendar"]);
    store.stop();
  });

  it("asks for a workspace when the account has none", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    expect(container.textContent).toContain("Name your workspace");

    type(container, "Workspace name", "Home");
    fireEvent.click(button(container, "Create"));
    await wait(50);
    expect(store.accountId).toBe("a2");
    expect(container.querySelector(".side")).not.toBeNull();
    store.stop();
  });

  it("lists favorite notes in the sidebar above the note tree", async () => {
    const server = fakeServer({ pages: [
      { id: "p1", kind: "page", title: "Home", favorite: false, updated_at: "2026-11-01T10:00:00Z" },
      { id: "p2", kind: "page", title: "Reading", favorite: true, updated_at: "2026-11-01T10:00:00Z" }
    ] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    const favorites = () => [...container.querySelectorAll(".side .favorites a")].map((a) => [a.textContent, a.getAttribute("href")]);
    expect(favorites()).toEqual([["Reading", "#/page/p2"]]);
    await store.favoritePage("p2");
    await wait();
    expect(container.querySelector(".side .favorites")).toBeNull();
    store.stop();
  });

  it("keeps the sidebar order and hidden links the next time the app opens", async () => {
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" });
    const links = (root: HTMLElement) => [...root.querySelectorAll(".side nav a")].map((a) => a.getAttribute("href")!.slice(2));
    const link = (root: HTMLElement, route: string) => root.querySelector<HTMLElement>(`.side nav a[href="#/${route}"]`)!;

    const store = new Store(storage, { fetch: server.fetch });
    const first = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    const root = first.container;
    // jsdom has no layout: the pointer is over the element the move is sent
    // to, and the top half of a 100px row means "drop before it".
    const pointer = (type: string, y: number) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 50, clientY: y, button: 0 });
    const today = link(root, "today");
    today.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON() {} });
    link(root, "calendar").dispatchEvent(pointer("pointerdown", 0));
    window.dispatchEvent(pointer("pointermove", 30));
    today.dispatchEvent(pointer("pointermove", 10));
    window.dispatchEvent(pointer("pointerup", 10));
    expect(links(root).slice(0, 3)).toEqual(["calendar", "today", "tasks"]);

    fireEvent.contextMenu(link(root, "pages"));
    await wait();
    const hide = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((m) => m.textContent?.trim() === "Hide")!;
    hide.focus();
    fireEvent.keyDown(hide, { key: "Enter" });
    // A menu item runs once the menu has closed, which jsdom never reports.
    await vi.waitFor(() => expect(links(root)).not.toContain("pages"));
    store.stop();
    first.unmount();

    const again = new Store(storage, { fetch: server.fetch });
    const second = render(() => <App store={again} />);
    await again.refresh();
    await wait();
    expect(links(second.container)).toEqual(["calendar", "today", "tasks"]);
    again.stop();
  });

  it("puts extension tabs under their own heading and keeps each section's order apart", async () => {
    const server = fakeServer({ preferences: { sidebar: { order: ["ext/people/people", "today", "ext/recipes/recipes", "tasks"] } } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const items = [
      { route: "today", label: "Today", icon: "•" },
      { route: "tasks", label: "Tasks", icon: "•" },
      { route: "ext/recipes/recipes", label: "Recipes", icon: "•", extensionId: "recipes" },
      { route: "ext/people/people", label: "People", icon: "•", extensionId: "people" }
    ];
    const { container } = render(() => (
      <SidebarNav store={store} items={items} route="today" go={() => {}} openTab={() => {}} />
    ));
    const navs = [...container.querySelectorAll("nav")].map((nav) => [...nav.querySelectorAll("a")].map((a) => a.getAttribute("href")));
    expect(navs).toEqual([["#/today", "#/tasks"], ["#/ext/people/people", "#/ext/recipes/recipes"]]);
    expect(container.querySelector("nav[aria-labelledby]")!.previousElementSibling!.textContent).toBe("Extensions");

    const people = container.querySelector<HTMLElement>('a[href="#/ext/people/people"]')!;
    fireEvent.contextMenu(people);
    await wait();
    const item = (text: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((m) => m.textContent?.trim() === text)!;
    expect(item("Move up").hasAttribute("data-disabled")).toBe(true);
    expect(item("Move down").hasAttribute("data-disabled")).toBe(false);
  });
});
