// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, onTestFinished, vi } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage, SIGN_IN_CODE } from "./fake_server.js";
import { preload } from "./preload";
import { App, screenFor } from "../src/app";
import { navigateTo } from "../src/platform";

vi.mock("../src/platform", async (original) => ({ ...(await original<object>()), navigateTo: vi.fn() }));
import { SidebarNav } from "../src/screens/sidebar";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ExtensionHost } from "../src/extensions/host";
import { inlineSandbox } from "../src/extensions/sandbox";

const COMMUNITY = resolve(fileURLToPath(import.meta.url), "../../../../community");
// The server's extension index and files, from the repository's community folder.
function communityFetch(url: string) {
  try {
    return Promise.resolve(new Response(readFileSync(resolve(COMMUNITY, new URL(url).pathname.replace(/^\/extensions\//, "")), "utf8")));
  } catch {
    return Promise.resolve(new Response("not here", { status: 404 }));
  }
}

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

// jsdom has no ResizeObserver; the calendar a tab can open makes one.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

function button(root: HTMLElement, text: string) {
  const found = [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === text || b.getAttribute("aria-label") === text);
  if (!found) throw new Error(`no button "${text}"`);
  return found;
}

// The step's own heading; the app preview beside it has headings of its own.
const heading = (root: HTMLElement) => root.querySelector(".gate-main h1")?.textContent;
// The step heading that has focus, which a screen reader reads on each move.
const focusedHeading = () => (document.activeElement?.tagName === "H1" ? document.activeElement.textContent : null);

function type(root: HTMLElement, label: string, value: string) {
  const input = [...root.querySelectorAll("label")].find((l) => l.textContent === label)?.control as HTMLInputElement;
  fireEvent.input(input, { target: { value } });
  return input;
}

// The AI routes the questions use, in front of a fake server: a model in
// use, and its follow-up to an answer.
function withAi(server: ReturnType<typeof fakeServer>, followUp: (body: any) => Response | object) {
  const calls: { path: string; body: any }[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(url)).pathname.replace(/^\/api\/v1/, "");
    if (!/^\/(ai\/settings|onboarding\/)/.test(path)) return server.fetch(String(url), init);
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ path, body });
    if (path === "/ai/settings") return json({ ai_enabled: true, servers: [], ai_instructions: "", providers: [{ id: "ap1", name: "Claude", kind: "anthropic", model: "claude-sonnet-5-5", endpoint: "https://api.anthropic.com", base_url: null, selected: true }] });
    const answer = followUp(body);
    return answer instanceof Response ? answer : json(answer);
  };
  return { fetch, calls };
}

afterEach(() => {
  vi.unstubAllEnvs();
  cleanup();
  document.getElementById("note")?.remove();
  location.hash = "";
});

describe("app", () => {
  beforeAll(() => preload("screens/gate", "screens/onboarding", "screens/views", "extensions/view"));

  it("walks from the server address through an email code to the workspace", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({}), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await wait();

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
    expect(container.querySelector(".error")?.textContent).toBe("That code is not right. Check it and try again.");
    expect(store.signedIn).toBe(false);

    type(container, "Code", SIGN_IN_CODE);
    fireEvent.click(button(container, "Sign in"));
    await wait(50);
    expect(store.accountId).toBe("a1");
    expect(container.querySelector(".app-head .workspace .name")?.textContent).toBe("Personal");
    expect(container.querySelector(".side nav a[aria-current=page]")?.textContent).toContain("Today");
    store.stop();
  });

  it("closes a dialog an old screen left open when the screen changes, not when a task is ticked", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    render(() => <App store={store} />);
    await wait(50);
    const task = await store.createTask({ title: "Call the plumber" });
    const dialog = document.createElement("dialog");
    dialog.setAttribute("open", "");
    // jsdom has no dialog methods.
    dialog.close = () => dialog.removeAttribute("open");
    document.body.append(dialog);

    await store.completeTask(task.id);
    await wait();
    expect(dialog.isConnected).toBe(true);

    await store.signOut();
    await wait();
    expect(screenFor(store)).toBe("signin");
    expect(dialog.isConnected).toBe(false);
    store.stop();
  });

  it("signs a new user in through GitHub in the browser and asks for their name and the workspace's", async () => {
    const server = fakeServer({ newUser: true, signIn: { email: false }, githubReady: 0 });
    const store = new Store(memoryStorage({ server: "https://s" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await wait();
    expect(container.textContent).toContain("Finish in your browser");
    expect(server.state.requests.find((r) => r.path === "/session/github/web")?.body).toEqual({ device_name: "Desktop app" });
    // The first poll comes after the poll interval.
    await wait(3100);
    expect(server.state.requests.filter((r) => r.path === "/session/github/web/token").map((r) => r.body)).toEqual([{ code: "web-code" }]);
    expect(heading(container)).toBe("Set up your workspace");

    fireEvent.click(button(container, "Create workspace"));
    expect(container.querySelector(".gate-main")?.textContent).toContain("Enter your name.");
    expect(server.state.requests.some((r) => r.path === "/profile")).toBe(false);

    type(container, "Your name", "Sam");
    fireEvent.click(button(container, "Work"));
    fireEvent.click(button(container, "Create workspace"));
    await wait(50);
    expect(server.state.requests.find((r) => r.path === "/profile")?.body).toMatchObject({ name: "Sam", workspace: "Work" });
    expect(container.querySelector(".app-head .workspace .name")?.textContent).toBe("Work");
    store.stop();
  }, 10000);

  it("asks a server set before Google sign-in again, offers Google first and signs in through it in the browser", async () => {
    const server = fakeServer({ signIn: { google: true }, githubReady: 0 });
    // Stored by an earlier version, which knew only GitHub and email.
    const store = new Store(memoryStorage({ server: "https://s", signin_github: "true", signin_email: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await wait();
    const choices = [...container.querySelectorAll<HTMLButtonElement>(".gate-main .stack.tight button")];
    expect(choices.map((b) => b.textContent)).toEqual(["Continue with Google", "Sign in with GitHub", "Sign in with email"]);
    expect(container.textContent).toContain("Any of these creates your account.");

    fireEvent.click(choices[0]!);
    await wait();
    expect(container.textContent).toContain("Finish in your browser");
    expect(container.textContent).not.toContain("Use a code instead");
    await wait(3100);
    expect(server.state.requests.filter((r) => r.path === "/session/google/web/token").map((r) => r.body)).toEqual([{ code: "web-code" }]);
    expect(store.signedIn).toBe(true);
    store.stop();
  }, 10000);

  it("signs in through Android's own browser tab and asks the server as soon as it closes", async () => {
    const tab = { postMessage: vi.fn(), onmessage: null as (() => void) | null };
    window.aquamarineSignIn = tab;
    onTestFinished(() => { delete window.aquamarineSignIn; });
    const systemBrowser = vi.spyOn(window, "open").mockReturnValue(null);
    onTestFinished(() => systemBrowser.mockRestore());
    const server = fakeServer({ signIn: { email: false }, githubReady: 1 });
    const store = new Store(memoryStorage({ server: "https://s" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await wait();
    const page = "https://s/session/github/start?code=web-code";
    expect(tab.postMessage.mock.calls).toEqual([[page]]);
    expect(server.state.requests.find((r) => r.path === "/session/github/web")?.body).toMatchObject({ return_to_app: true });

    // Android may refuse the app's requests while the tab covers it.
    const polls = () => server.state.requests.filter((r) => r.path === "/session/github/web/token").length;
    await wait(3100);
    expect(polls()).toBe(0);
    expect(container.textContent).toContain("Finish in your browser");

    // Closed before the sign-in was finished.
    tab.onmessage?.();
    await wait();
    expect(polls()).toBe(1);
    expect(container.textContent).not.toContain("Finish in your browser");
    expect(store.signedIn).toBe(false);

    fireEvent.click(button(container, "Open again"));
    expect(tab.postMessage.mock.calls).toEqual([[page], [page]]);
    expect(container.textContent).toContain("Finish in your browser");
    tab.onmessage?.();
    await wait();
    expect(store.signedIn).toBe(true);
    expect(systemBrowser).not.toHaveBeenCalled();
    store.stop();
  }, 10000);

  it("goes on with a browser sign-in after a failed request and after a restart, until it is refused", async () => {
    const systemBrowser = vi.spyOn(window, "open").mockReturnValue(null);
    onTestFinished(() => systemBrowser.mockRestore());
    const server = fakeServer({ signIn: { email: false }, githubReady: 0 });
    let answer: "offline" | "refused" | null = "offline";
    const fetch: typeof server.fetch = async (url, init) => {
      if (answer && String(url).endsWith("/web/token")) {
        if (answer === "offline") throw new TypeError("Failed to fetch");
        return new Response(JSON.stringify({ error: "The sign-in was cancelled in the browser." }), { status: 401, headers: { "Content-Type": "application/json" } });
      }
      return server.fetch(url, init);
    };
    const storage = memoryStorage({ server: "https://s", signin_github: "true" });
    const open = () => {
      const store = new Store(storage, { fetch });
      return { store, ...render(() => <App store={store} />) };
    };
    const starts = () => server.state.requests.filter((r) => r.path === "/session/github/web").length;

    const first = open();
    await wait(3100);
    expect(first.container.querySelector("[role=alert]")).toBeNull();
    expect(first.container.textContent).toContain("Finish in your browser");
    first.unmount();
    first.store.stop();

    answer = null;
    const second = open();
    await vi.waitFor(() => expect(second.store.signedIn).toBe(true));
    expect(starts()).toBe(1);
    second.unmount();
    second.store.stop();

    // A refusal ends it: the next start asks for a new one.
    for (const key of ["token", "account", "needs_profile"]) storage.removeItem(key);
    answer = "refused";
    const third = open();
    await wait();
    expect(starts()).toBe(2);
    await wait(3100);
    expect(third.container.querySelector("[role=alert]")?.textContent).toBe("The sign-in was cancelled in the browser.");
    third.unmount();
    third.store.stop();
    const fourth = open();
    await wait();
    expect(starts()).toBe(3);
    fourth.store.stop();
  }, 15000);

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
    expect(heading(container)).toBe("Set up your workspace");
    // The abandoned browser sign-in is never polled.
    expect(server.state.requests.some((r) => r.path === "/session/github/web/token")).toBe(false);
    store.stop();
  });

  it.each([
    { at: "workday", shows: "What will you use Aquamarine for?" },
    { at: "model", shows: "What are you working on right now?" },
    { at: "about", shows: "What are you working on right now?" },
    { at: "look", shows: "Light or dark?" },
    { at: "first", shows: "Light or dark?" }
  ])("opens a screen that exists for a setup left at $at in an older app, and finishes with its answers", async ({ at, shows }) => {
    const server = fakeServer({ onboarded: false });
    server.state.onboardingStep = at;
    server.state.onboardingAnswers = { uses: ["study"], hours: "evenings" };
    server.state.member = {
      at: 2, answers: { working_on: "thesis and moving flat", days: "lab", dropping: null, people: null }, follow_ups: {}, facts: [], done: false,
      drafts: [{ title: "Outline the methods", minutes: 45, project: "PhD thesis" }, { title: "Book a van", minutes: 20, project: "Gone" }], added: [0, 1],
      ...(at === "first" ? { projects: ["PhD thesis"] } : {})
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    expect(heading(container)).toBe(shows);
    const bars = at === "first" ? ["PhD thesis"] : ["Thesis", "Moving flat"];
    expect([...container.querySelectorAll(".person-picture .pp-bar")].map((b) => b.textContent)).toEqual(bars);
    while (heading(container) !== "Light or dark?") {
      fireEvent.click(button(container, "Next"));
      await wait();
    }
    fireEvent.click(button(container, "Open Today"));
    await wait(50);
    const finish = server.state.requests.filter((r) => r.path === "/onboarding" && r.method === "PATCH").at(-1)!.body;
    expect(finish).toEqual({
      step: "first", projects: bars, ask_later: true, answers: { uses: ["study"], hours: "evenings" },
      tasks: [{ title: "Outline the methods", minutes: 45, project: at === "first" ? "PhD thesis" : null }, { title: "Book a van", minutes: 20, project: null }]
    });
    store.stop();
  });

  it("walks a new workspace through onboarding before the shell", async () => {
    vi.stubEnv("TZ", "Australia/Sydney");
    const server = fakeServer({ onboarded: false });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    // Until the server says whether it is onboarded, no shell and no stand-in name.
    expect(container.querySelector(".app")).toBeNull();
    expect(container.querySelector(".app-loading")).not.toBeNull();
    await store.refresh();
    await vi.waitFor(() => expect(heading(container)).toBe("What will you use Aquamarine for?"));
    await vi.waitFor(() => expect(focusedHeading()).toBe("What will you use Aquamarine for?"));
    expect(container.querySelector("input[type=time]")).toBeNull();
    fireEvent.click(button(container, "Change days, time zone or week start"));
    // The button goes; focus moves to the first field it opened.
    await vi.waitFor(() => expect(container.querySelector(".onb-workday")!.contains(document.activeElement)).toBe(true));
    fireEvent.click(button(container, "12-hour"));
    expect(button(container, "12-hour").getAttribute("aria-pressed")).toBe("true");
    // The hour choices switch to the new clock.
    expect(container.textContent).toContain("Weekdays9:00 am – 5:00 pm");

    fireEvent.click(button(container, "Next"));
    await wait();
    const workday = server.state.requests.find((r) => r.path === "/onboarding" && r.body.step === "workday")?.body;
    expect(workday.step).toBe("workday");
    expect(workday.preferences.time_format).toBe("12h");
    // Left alone, the time zone is this device's.
    expect(workday.preferences.timezone).toBe("Australia/Sydney");
    expect(heading(container)).toBe("What are you working on right now?");
    // A question starts in its answer box, which the heading labels.
    await vi.waitFor(() => expect(document.activeElement).toBe(container.querySelector("textarea.onb-answer")));
    fireEvent.click([...container.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Bring "))!);
    await vi.waitFor(() => expect(document.querySelector("[role=dialog]")?.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await wait();
    // Repeats, in any case, and empty lines make nothing; going back and on makes nothing twice.
    fireEvent.input(container.querySelector("textarea")!, { target: { value: "Work\n\n  Garden \nwork\n" } });
    expect([...container.querySelectorAll(".pp-bar")].map((b) => b.textContent)).toEqual(["Work", "Garden"]);
    fireEvent.click(button(container, "Next"));
    fireEvent.click(button(container, "Back"));
    expect(container.querySelector("textarea")!.value).toBe("Work\n\n  Garden \nwork\n");
    fireEvent.click(button(container, "Next"));
    expect(heading(container)).toBe("Light or dark?");
    await vi.waitFor(() => expect(focusedHeading()).toBe("Light or dark?"));

    expect(container.querySelector(".swatch")).toBeNull();
    fireEvent.click(button(container, "Dark"));
    await wait();
    expect(store.pref("theme")).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(button(container, "Dark").getAttribute("aria-pressed")).toBe("true");
    const look = server.state.requests.filter((r) => r.path === "/onboarding" && r.method === "PATCH").at(-1)!.body;
    // No accent: the look step does not take it.
    expect(look.preferences).toMatchObject({ theme: "dark" });
    expect(look.preferences).not.toHaveProperty("accent");

    fireEvent.click(button(container, "Open Today"));
    await wait(50);
    const finish = server.state.requests.filter((r) => r.path === "/onboarding" && r.method === "PATCH").at(-1)!.body;
    expect(finish).toEqual({
      step: "first", projects: ["Work", "Garden"], ask_later: true, answers: { uses: [], hours: null },
      member: { answers: { working_on: "Work\n\n  Garden \nwork" }, follow_ups: { working_on: null }, projects: ["Work", "Garden"], facts: [] }
    });
    // Nobody asked about crash reports, so setup answers nothing.
    expect(server.state.requests.some((r) => "diagnostics_consent" in (r.body ?? {}))).toBe(false);
    expect(container.querySelector(".app-head .workspace .name")?.textContent).toBe("Personal");
    expect(store.projects.get("pr1")?.name).toBe("Work");
    store.stop();
  });

  it("gives a member who joins a set-up workspace only light or dark, leaving the workspace's onboarding alone", async () => {
    const server = fakeServer({ setupPending: true, role: "member" });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await vi.waitFor(() => expect(heading(container)).toBe("Light or dark?"));
    expect(container.querySelector(".app")).toBeNull();
    expect(() => button(container, "Back")).toThrow();
    fireEvent.click(button(container, "Dark"));
    await wait();
    fireEvent.click(button(container, "Open Today"));
    await vi.waitFor(() => expect(container.querySelector(".app")).not.toBeNull());
    const patches = server.state.requests.filter((r) => r.path === "/onboarding" && r.method === "PATCH").map((r) => r.body);
    expect(patches.map((b) => b.step)).toEqual(["look", "first"]);
    // Neither the workspace's step, its answers nor its projects are touched.
    expect(patches.at(-1)).toEqual({ step: "first", ask_later: true });
    expect(store.needsMemberSetup).toBe(false);
    store.stop();
  });

  it("opens a joined workspace's own steps from the Join answer, without the shell, before /me answers", async () => {
    const server = fakeServer();
    let hold: Promise<void> | null = null;
    let release = () => {};
    const fetch = async (url: string, init: RequestInit = {}) => {
      const path = new URL(url).pathname.replace(/^\/api\/v1/, "");
      if (path === "/invitations/i1/accept") return new Response(JSON.stringify({ id: "a2", name: "Lab", onboarded: true, setup_pending: true }), { status: 200, headers: { "Content-Type": "application/json" } });
      if (hold && path === "/me") await hold;
      return server.fetch(url, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: fetch as typeof globalThis.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await vi.waitFor(() => expect(container.querySelector(".app")).not.toBeNull());
    server.me.account = { ...server.me.account, id: "a2", name: "Lab", role: "member", setup_pending: true };
    hold = new Promise((r) => (release = r));
    void store.acceptInvitation("i1");
    await vi.waitFor(() => expect(heading(container)).toBe("Light or dark?"));
    expect(container.querySelector(".app")).toBeNull();
    release();
    await wait();
    expect(heading(container)).toBe("Light or dark?");
    store.stop();
  });

  it("lets a member who joins skip their steps and land on Today", async () => {
    const server = fakeServer({ setupPending: true, role: "member" });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await vi.waitFor(() => expect(heading(container)).toBe("Light or dark?"));
    fireEvent.click(button(container, "Skip setup and go to Today"));
    await vi.waitFor(() => expect(container.querySelector(".app")).not.toBeNull());
    expect(server.state.requests.filter((r) => r.path === "/onboarding" && r.method === "PATCH").map((r) => r.body)).toEqual([{ step: "first", skip: true, ask_later: true }]);
    store.stop();
  });

  it("unticks the hours choice once the times no longer match it, and ticks it again when they do", async () => {
    const server = fakeServer({ onboarded: false });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    const radio = (text: string) => [...container.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(text))!.querySelector("input")!;
    fireEvent.click(radio("Weekdays"));
    fireEvent.click(button(container, "Change days, time zone or week start"));
    const start = container.querySelector<HTMLInputElement>("input[type=time]")!;
    fireEvent.change(start, { target: { value: "08:30" } });
    expect([...container.querySelectorAll<HTMLInputElement>("input[name=onb-hours]")].filter((r) => r.checked)).toEqual([]);
    fireEvent.change(start, { target: { value: "07:00" } });
    fireEvent.change(container.querySelectorAll<HTMLInputElement>("input[type=time]")[1], { target: { value: "15:00" } });
    expect(radio("Early weekdays").checked).toBe(true);
    fireEvent.click(button(container, "Next"));
    await wait();
    expect(server.state.onboardingAnswers.hours).toBe("early");
    store.stop();
  });

  it("saves the uses and hours of the first screen and lands on Today", async () => {
    const server = fakeServer({ onboarded: false });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    const choose = (text: string) => fireEvent.click([...container.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(text))!.querySelector("input")!);

    choose("Study");
    choose("Writing and notes");
    choose("Evenings");
    fireEvent.click(button(container, "Change days, time zone or week start"));
    expect((container.querySelector("input[type=time]") as HTMLInputElement).value).toBe("18:00");
    expect(container.querySelector<HTMLInputElement>("input[aria-label='Sunday']")!.checked).toBe(true);
    choose("Personal life");
    fireEvent.click(button(container, "Next"));
    await wait();
    expect(server.state.onboardingAnswers).toEqual({ uses: ["study", "personal", "writing"], hours: "evenings" });
    expect(server.state.requests.find((r) => r.path === "/onboarding" && r.body.step === "workday")?.body.preferences)
      .toMatchObject({ work_start: "18:00", work_end: "22:00", work_days: ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] });
    fireEvent.click(button(container, "Skip"));
    fireEvent.click(button(container, "Open Today"));
    await wait(50);
    expect(server.state.requests.filter((r) => r.path === "/onboarding").at(-1)!.body)
      .toEqual({ step: "first", projects: [], ask_later: true, answers: { uses: ["study", "personal", "writing"], hours: "evenings" } });
    expect(location.hash).toBe("#/today");
    expect(container.querySelector(".today-timeline")).not.toBeNull();
    store.stop();
  });

  it("skips onboarding without creating anything, keeping only this device's time zone", async () => {
    vi.stubEnv("TZ", "Australia/Sydney");
    const server = fakeServer({ onboarded: false });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    fireEvent.click([...container.querySelectorAll("label")].find((l) => l.textContent?.trim() === "Work")!.querySelector("input")!);
    fireEvent.click(button(container, "Skip setup and go to Today"));
    await wait(50);
    expect(server.state.requests.filter((r) => r.path === "/onboarding" && r.method === "PATCH").map((r) => r.body))
      .toEqual([{ step: "first", skip: true, ask_later: true, answers: { uses: ["work"], hours: null } }]);
    await vi.waitFor(() => expect(server.state.requests.filter((r) => r.path === "/me" && r.method === "PATCH").map((r) => r.body.preferences))
      .toEqual([{ timezone: "Australia/Sydney" }]));
    expect(store.needsOnboarding).toBe(false);
    expect(container.querySelector(".side nav a[aria-current=page]")?.textContent).toContain("Today");
    store.stop();
  });

  it.each([
    ["owner", true, "Bring a calendar, Todoist or notes"],
    ["member", true, "Bring notes"]
  ])("offers the ways to bring things in this server has under what they work on, as %s with Todoist set up: %s", async (role, todoist, label) => {
    const connections = [
      { provider: "todoist", name: "Todoist", summary: "Tasks and projects", configured: todoist, settings: [], connection: null },
      { provider: "outlook_calendar", name: "Outlook Calendar", summary: "", configured: true, settings: [], connection: null }
    ];
    const server = fakeServer({ onboarded: false, role, connections });
    server.state.onboardingStep = "about";
    server.state.member = { at: 2, answers: { working_on: null, days: null, dropping: null, people: null }, follow_ups: {}, facts: [], done: false };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    const link = () => [...container.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Bring "));
    expect(link()?.textContent).toBe(label);
    fireEvent.click(link()!);
    await wait();
    const bring = document.querySelector("[role=dialog]")!;
    expect(bring.querySelector("h2")?.textContent).toBe(label);
    const buttons = [...bring.querySelectorAll("button")].map((b) => b.textContent);
    expect(buttons.includes("Choose files")).toBe(true);
    expect(bring.textContent!.includes("Calendar feeds")).toBe(role === "owner");
    expect(bring.textContent).not.toContain("No calendar feeds");
    expect(buttons.filter((b) => b === "Connect")).toHaveLength(role === "owner" && todoist ? 1 : 0);
    expect(bring.textContent).not.toContain("Outlook");
    store.stop();
  });

  it("starts the second screen in its text box at the top of the page, and Ctrl+Enter goes on", async () => {
    const server = fakeServer({ onboarded: false });
    server.state.onboardingStep = "about";
    server.state.member = { at: 0, answers: { working_on: null, days: null, dropping: null, people: null }, follow_ups: {}, facts: [], done: false };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    const box = () => container.querySelector<HTMLTextAreaElement>("textarea.onb-answer")!;
    expect(document.activeElement).toBe(box());
    // jsdom keeps no scroll position, so the panel records the one set.
    const panel = container.querySelector<HTMLElement>(".gate-main")!;
    let top = 0;
    Object.defineProperty(panel, "scrollTop", { configurable: true, get: () => top, set: (v: number) => { top = v; } });
    panel.scrollTop = 400;

    fireEvent.input(box(), { target: { value: "Thesis" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    await wait();
    expect(heading(container)).toBe("What are you working on right now?");
    fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });
    await wait();
    expect(heading(container)).toBe("Light or dark?");
    expect(focusedHeading()).toBe("Light or dark?");
    expect(top).toBe(0);
    // Saved with the move, so a reload right away keeps it.
    await wait();
    expect(server.state.member.answers.working_on).toBe("Thesis");
    expect(server.state.member.projects).toEqual(["Thesis"]);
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
    expect(heading(container)).toBe("What are you working on right now?");
    await wait();
    expect(heading(container)).toBe("What will you use Aquamarine for?");
    expect(container.querySelector(".onboarding [role=alert]")?.textContent).toBe("Work end must be after work start");
    store.stop();
  });

  // Finished setup, then connected a first model on this device.
  function owing() {
    const server = fakeServer();
    Object.assign(server.me.account, { questions_pending: true });
    Object.assign(server.me.user, { ai_enabled: true });
    server.state.member = { at: 0, answers: { working_on: null, days: null, dropping: null, people: null }, follow_ups: {}, facts: [], done: true, owed: ["days", "dropping", "people"] };
    return server;
  }
  async function questions(server: ReturnType<typeof fakeServer>, followUp: (body: any) => Response | object) {
    const ai = withAi(server, followUp);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true", asking: server.me.user.id }), { fetch: ai.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await vi.waitFor(() => expect(heading(container)).toBe("What does a usual day hold?"));
    return { ...ai, store, container };
  }

  it("asks the three questions after a model is connected, one follow-up per answer, and sends them once", async () => {
    const server = owing();
    const lab = { question: "days", text: "Lab on Tuesdays", kind: "note" };
    const { store, container } = await questions(server, (body) => ({ follow_up: body.follow_ups.days ? null : "Which days are you in the lab?", facts: [lab] }));
    expect(container.querySelectorAll(".onb-dots li")).toHaveLength(3);
    expect(container.textContent).toContain("Answers are sent to api.anthropic.com to write follow-ups.");
    fireEvent.input(container.querySelector("textarea")!, { target: { value: "lab" } });
    fireEvent.click(button(container, "Next"));
    await wait();
    expect(heading(container)).toBe("Which days are you in the lab?");
    expect(container.querySelector(".onb-said")?.textContent).toBe("lab");
    fireEvent.input(container.querySelector("textarea")!, { target: { value: "Tuesdays" } });
    fireEvent.click(button(container, "Next"));
    await wait();
    expect(container.querySelector(".pp-memory")?.textContent).toBe("Lab on Tuesdays");
    fireEvent.click(button(container, "Skip"));
    await wait();
    expect(heading(container)).toBe("Who do you deal with most?");
    fireEvent.click(button(container, "Skip"));
    await vi.waitFor(() => expect(container.querySelector(".app")).not.toBeNull());
    const finish = server.state.requests.filter((r) => r.path === "/onboarding" && r.method === "PATCH").at(-1)!.body;
    expect(finish).toEqual({ step: "questions", member: {
      at: 3, answers: { working_on: null, days: "lab", dropping: null, people: null }, facts: [lab],
      follow_ups: { working_on: null, days: { question: "Which days are you in the lab?", answer: "Tuesdays" }, dropping: null, people: null }
    } });
    expect(store.needsQuestions).toBe(false);
    store.stop();
  });

  it("leaves another device of the person on what it shows", async () => {
    const server = owing();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await vi.waitFor(() => expect(container.querySelector(".app")).not.toBeNull());
    store.stop();
  });

  it("asks a new follow-up when an answer changes, without the old one's answer", async () => {
    const { store, container, calls } = await questions(owing(), (body) => ({ follow_up: `When is the ${body.answers.days}?`, facts: [] }));
    const say = async (text: string) => {
      fireEvent.input(container.querySelector("textarea")!, { target: { value: text } });
      fireEvent.click(button(container, "Next"));
      await wait();
    };
    await say("lab");
    await say("Tuesday");
    expect(heading(container)).toBe("What do you keep losing track of?");
    fireEvent.click(button(container, "Back"));
    expect(heading(container)).toBe("When is the lab?");
    fireEvent.click(button(container, "Back"));
    await say("gym");
    expect(calls.filter((c) => c.path === "/onboarding/follow_up").at(-1)!.body.follow_ups).toEqual({});
    expect(heading(container)).toBe("When is the gym?");
    store.stop();
  });

  it("goes on without the model when it cannot be reached", async () => {
    const { store, container, calls } = await questions(owing(), () => new Response(JSON.stringify({ error: "no" }), { status: 502, headers: { "Content-Type": "application/json" } }));
    for (const text of ["lab", "bills"]) {
      fireEvent.input(container.querySelector("textarea")!, { target: { value: text } });
      fireEvent.click(button(container, "Next"));
      await wait();
    }
    expect(heading(container)).toBe("Who do you deal with most?");
    expect(container.textContent).toContain("Claude could not be reached. Your answers are kept.");
    expect(calls.filter((c) => c.path === "/onboarding/follow_up")).toHaveLength(1);
    store.stop();
  });

  it("walks a workspace switched to from another through every step, with that workspace's hours and a way back", async () => {
    vi.stubEnv("TZ", "Australia/Sydney");
    const server = fakeServer({ preferences: { work_start: "07:00", work_end: "15:00", work_days: ["monday", "tuesday", "wednesday", "thursday", "friday"] } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await store.refresh();
    await wait();
    // The fake answers one workspace: the new one, from here on.
    server.me.account = { ...server.me.account, id: "a2", name: "Thesis", onboarded: false, preferences: { theme: "system", time_format: "24h" } };
    await store.createWorkspace("Thesis");
    await wait();
    expect(server.state.requests.find((r) => r.method === "POST" && r.path === "/accounts")?.body).toEqual({ name: "Thesis", timezone: "Australia/Sydney" });
    expect(heading(container)).toBe("What will you use Aquamarine for?");
    expect(container.querySelector(".setup-steps li[aria-current='step']")?.textContent).toBe("Set up, 1 of 3");
    expect([...container.querySelectorAll("label")].find((l) => l.textContent?.startsWith("Early weekdays"))!.querySelector("input")!.checked).toBe(true);
    fireEvent.click(button(container, "Change days, time zone or week start"));
    expect([...container.querySelectorAll<HTMLInputElement>("input[type=time]")].map((i) => i.value)).toEqual(["07:00", "15:00"]);
    expect(button(container, "Back to Personal")).toBeTruthy();
    fireEvent.click(button(container, "Next"));
    await wait();
    expect(server.state.requests.find((r) => r.path === "/onboarding" && r.body.step === "workday")?.body.preferences).toMatchObject({ work_start: "07:00", work_end: "15:00", timezone: "Australia/Sydney" });
    expect(heading(container)).toBe("What are you working on right now?");
    fireEvent.click(button(container, "Skip"));
    expect(heading(container)).toBe("Light or dark?");

    server.me.account = { ...server.me.account, id: "a1", name: "Personal", onboarded: true };
    fireEvent.click(button(container, "Back to Personal"));
    await wait(50);
    expect(store.accountId).toBe("a1");
    store.stop();
  });

  it("adds the server's search results to the palette's local matches without repeating one", async () => {
    const server = fakeServer({
      tasks: [
        { id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: [] },
        { id: "t2", title: "Home insurance", status: "done", position: 2, tags: [] }
      ]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    render(() => <App store={store} />);
    await store.refresh();
    await wait();

    fireEvent.keyDown(document, { key: "k", altKey: true });
    await wait();
    const palette = document.querySelector(".app-head .head-results");
    expect(palette).not.toBeNull();
    fireEvent.input(document.querySelector(".app-head .head-search input")!, { target: { value: "hom" } });
    // The last row hands the query to the full search.
    const rows = () => [...palette!.querySelectorAll('[role="option"]')].map((li) => li.textContent).slice(0, -1);
    expect(rows()).toEqual(["HomeNote"]);
    // Few local matches: the server's search adds what the store does not hold, without repeating the page.
    await wait(300);
    expect(rows()).toEqual(["HomeNote", "Home insuranceDone"]);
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

  it("asks for a workspace when the account has none", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", signin_github: "true" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await wait();
    expect(container.textContent).toContain("Set up your workspace");

    type(container, "Workspace name", "Home");
    fireEvent.click(button(container, "Create"));
    await wait(50);
    expect(store.accountId).toBe("a2");
    expect(container.querySelector(".side")).not.toBeNull();
    store.stop();
  });

  it("keeps the sidebar order and hidden links the next time the app opens", async () => {
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" });
    const links = (root: HTMLElement) => [...root.querySelectorAll(".side nav a:not(.nav-add)")].map((a) => a.getAttribute("href")!.slice(2));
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

    fireEvent.contextMenu(link(root, "tasks"));
    await wait();
    const hide = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((m) => m.textContent?.trim() === "Hide")!;
    hide.focus();
    fireEvent.keyDown(hide, { key: "Enter" });
    // A menu item runs once the menu has closed, which jsdom never reports.
    await vi.waitFor(() => expect(links(root)).not.toContain("tasks"));
    store.stop();
    first.unmount();

    const again = new Store(storage, { fetch: server.fetch });
    const second = render(() => <App store={again} />);
    await again.refresh();
    await wait();
    expect(links(second.container)).toEqual(["calendar", "today", "channels"]);
    again.stop();
  });

  it("draws an extension's sidebar entry and tab title from its last run before the extension host starts", async () => {
    // People is in Collections, and in the sidebar once shown there.
    const server = fakeServer({ preferences: { sidebar: { shown: ["ext/people"] } } });
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await host.load();
    await host.install((await host.index()).find((e) => e.id === "people")!);
    await host.enable("people");
    await vi.waitFor(() => expect(host.views().map((v) => v.name)).toEqual(["People"]));
    store.stop();

    // The next start, before the app has made its extension host.
    location.hash = "#/ext/people/people";
    const again = new Store(storage, { fetch: server.fetch });
    const { container } = render(() => <App store={again} />);
    await again.refresh();
    await wait();
    const entry = () => container.querySelector('nav[aria-labelledby="side-extensions"] a[href="#/ext/people"]')?.textContent ?? "";
    const title = () => container.querySelector('[role="tab"][aria-selected="true"] .label')?.textContent;
    expect([entry(), title()]).toEqual([expect.stringContaining("People"), "People"]);

    // They stay while the host is made and starts People.
    const missing: string[] = [];
    const watch = new MutationObserver((records) => {
      const gone = records.some((r) => [...r.removedNodes].some((n) => n.nodeType === 1 && ((n as Element).matches('a[href="#/ext/people"]') || !!(n as Element).querySelector('a[href="#/ext/people"]'))));
      const untitled = records.some((r) => r.target.textContent === "Extension" || [...r.addedNodes].some((n) => n.textContent === "Extension"));
      if (gone || untitled || !entry().includes("People") || title() !== "People") missing.push(`${entry()} | ${title()}`);
    });
    watch.observe(container, { childList: true, subtree: true, characterData: true });
    const later = new ExtensionHost(again, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await later.load();
    await vi.waitFor(() => expect(later.states()[0]).toMatchObject({ id: "people", running: true }));
    await wait();
    watch.disconnect();
    expect(missing).toEqual([]);
    await vi.waitFor(() => expect(container.querySelector(".ext-view")).not.toBeNull());
    again.stop();
  });

  it("puts extension tabs under their own heading and keeps each section's order apart, an order saved with the old long addresses too", async () => {
    const server = fakeServer({ preferences: { sidebar: { order: ["ext/people/people", "today", "ext/recipes/recipes", "tasks"] } } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const items = [
      { route: "today", label: "Today", icon: "•" },
      { route: "tasks", label: "Tasks", icon: "•" },
      { route: "ext/recipes", label: "Recipes", icon: "•", extensionId: "recipes" },
      { route: "ext/people", label: "People", icon: "•", extensionId: "people" }
    ];
    const { container } = render(() => (
      <SidebarNav store={store} items={items} route="today" go={() => {}} openTab={() => {}} />
    ));
    const navs = [...container.querySelectorAll("nav")].map((nav) => [...nav.querySelectorAll("a:not(.nav-add)")].map((a) => a.getAttribute("href")));
    expect(navs).toEqual([["#/today", "#/tasks"], ["#/ext/people", "#/ext/recipes"]]);
    expect(container.querySelector("nav[aria-labelledby]")!.previousElementSibling!.textContent).toBe("Extensions");

    const people = container.querySelector<HTMLElement>('a[href="#/ext/people"]')!;
    fireEvent.contextMenu(people);
    await wait();
    const item = (text: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((m) => m.textContent?.trim() === text)!;
    expect(item("Move up").hasAttribute("data-disabled")).toBe(true);
    expect(item("Move down").hasAttribute("data-disabled")).toBe(false);
  });

  it("changes the look of the open page's tabs as soon as the Tabs setting changes", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    render(() => <App store={store} />);
    const look = () => document.documentElement.dataset.tabLook;
    await vi.waitFor(() => expect(look()).toBe("text"));
    await store.updatePreferences({ tabs: "tiles" });
    await vi.waitFor(() => expect(look()).toBe("tiles"));
    store.stop();
  });
});
