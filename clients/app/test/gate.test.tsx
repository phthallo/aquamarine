// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { CODE_REFUSALS, fakeServer, memoryStorage, SIGN_IN_CODE } from "./fake_server.js";
import { preload } from "./preload";
import { App } from "../src/app";
import { About } from "../src/screens/settings/about";

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

const field = (root: HTMLElement, label: string) =>
  [...root.querySelectorAll("label")].find((l) => l.textContent === label)?.control as HTMLInputElement;

const buttons = (root: HTMLElement) => [...root.querySelectorAll("button")].map((b) => b.textContent?.trim());

beforeAll(() => preload("screens/gate"));
afterEach(() => cleanup());

describe("a plain http server address", () => {
  const warning = "Not encrypted: anyone on the network can read what's sent.";

  it.each([
    ["http://192.168.1.5:3000", true],
    ["http://notes.lan.example", true],
    ["https://notes.example.com", false],
    ["http://localhost:3000", false],
    ["http://127.0.0.1:3000", false],
    ["http://[::1]:3000", false],
    ["http://nas.local", false],
    ["http://100.101.1.2:3000", false],
    ["http://box.tail1234.ts.net", false],
    ["http://100.128.0.1", true]
  ])("%s shows the warning under the field: %s", async (address, shown) => {
    const store = new Store(memoryStorage({}), { fetch: fakeServer().fetch });
    const { container } = render(() => <App store={store} />);
    await wait();
    fireEvent.input(field(container, "Server"), { target: { value: address } });
    expect(container.textContent!.includes(warning)).toBe(shown);
    store.stop();
  });

  it("is flagged in About beside the connected server", async () => {
    const store = new Store(memoryStorage({ server: "http://192.168.1.5:3000", token: "tok", account: "a1" }), { fetch: fakeServer().fetch });
    const { container } = render(() => <About store={store} />);
    expect(container.textContent).toContain(warning);
    store.stop();
  });
});

describe("the server choice in a build with a hosted server", () => {
  const hosted = "https://hosted.example";
  beforeEach(() => { vi.stubEnv("VITE_DEFAULT_SERVER", `${hosted}/`); });
  afterEach(() => { vi.unstubAllEnvs(); });

  const option = (root: HTMLElement, label: string) =>
    [...root.querySelectorAll<HTMLInputElement>("input[name=server-choice]")].find((i) => i.closest("label")?.textContent?.startsWith(label))!;
  const press = (root: HTMLElement, label: string) => fireEvent.click([...root.querySelectorAll("button")].find((b) => b.textContent === label)!);

  it("starts on the hosted server, with no address to type, and connects to it", async () => {
    const store = new Store(memoryStorage({}), { fetch: fakeServer().fetch });
    const { container } = render(() => <App store={store} />);
    await wait();
    expect(option(container, "hosted.example").checked).toBe(true);
    expect(field(container, "Server")).toBeUndefined();
    press(container, "Continue");
    await wait();
    expect(store.server).toBe(hosted);
    store.stop();
  });
});

describe("sign-in gate", () => {
  it("checks the server once when Enter is pressed again during the check", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({}), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await wait();
    const input = field(container, "Server");
    fireEvent.input(input, { target: { value: "https://s" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });
    await wait();
    expect(server.state.requests.filter((r) => r.path === "/server")).toHaveLength(1);
    store.stop();
  });

  it("says a server with no sign-in method cannot be signed in to, instead of asking for an email", async () => {
    const server = fakeServer({ signIn: { github: false, email: false } });
    const store = new Store(memoryStorage({ server: "https://s" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await wait();
    expect(field(container, "Email")).toBeUndefined();
    expect(container.querySelector(".error")?.textContent).toContain("no sign-in method");
    expect(buttons(container)).toEqual(expect.arrayContaining(["Try again", "Change server"]));
    store.stop();
  });

  it("does not ask for a numeric keyboard for the code, which has letters", async () => {
    const server = fakeServer({ signIn: { github: false } });
    const store = new Store(memoryStorage({ server: "https://s" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await wait();
    fireEvent.input(field(container, "Email"), { target: { value: "sam@example.com" } });
    fireEvent.click([...container.querySelectorAll("button")].find((b) => b.textContent === "Send code")!);
    await wait();
    expect(field(container, "Code").getAttribute("inputmode")).not.toBe("numeric");
    store.stop();
  });

  it("on a server with sign-ups closed, offers a request for access instead of going straight to GitHub, and promises no email", async () => {
    const server = fakeServer({ signIn: { github: true, email: false }, signUp: "closed" });
    const store = new Store(memoryStorage({}), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await wait();
    fireEvent.input(field(container, "Server"), { target: { value: "https://s" } });
    fireEvent.keyDown(field(container, "Server"), { key: "Enter" });
    await wait();
    expect(buttons(container)).toEqual(expect.arrayContaining(["Sign in with GitHub", "Request access"]));
    expect(field(container, "Email")).toBeUndefined();
    fireEvent.click([...container.querySelectorAll("button")].find((b) => b.textContent === "Request access")!);
    fireEvent.input(field(container, "Email"), { target: { value: " sam@example.com " } });
    fireEvent.click([...container.querySelectorAll("button")].find((b) => b.textContent === "Request access")!);
    await wait();
    expect(server.state.requests.find((r) => r.path === "/access_requests")?.body).toMatchObject({ email_address: "sam@example.com" });
    expect(container.textContent).toContain("sign in with GitHub as sam@example.com");
    expect(container.textContent).not.toMatch(/email you|we'll email|check your inbox/i);
    store.stop();
  });

  it("puts the form and its heading in the page's main landmark, so a screen reader can jump to it", async () => {
    const store = new Store(memoryStorage({}), { fetch: fakeServer().fetch });
    const { container } = render(() => <App store={store} />);
    await wait();
    const mains = [...container.querySelectorAll("main")].filter((m) => !m.closest("[aria-hidden=true]"));
    expect(mains).toHaveLength(1);
    expect(mains[0].contains(field(container, "Server"))).toBe(true);
    expect(mains[0].querySelector("h1, h2")?.textContent).toContain("Connect to your server");
    store.stop();
  });
});

describe("an emailed sign-in code", () => {
  const press = (root: HTMLElement, label: string) => fireEvent.click([...root.querySelectorAll("button")].find((b) => b.textContent === label)!);
  const typeIn = (root: HTMLElement, label: string, value: string) => fireEvent.input(field(root, label), { target: { value } });
  const signIns = (server: ReturnType<typeof fakeServer>) => server.state.requests.filter((r) => r.method === "POST" && r.path === "/session").map((r) => ({ code: r.body.code, pending: r.body.pending, email: r.body.email_address }));

  async function codeForm(email = "sam@example.com") {
    const server = fakeServer({ signIn: { github: false } });
    const store = new Store(memoryStorage({ server: "https://s" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await wait();
    typeIn(container, "Email", email);
    press(container, "Send code");
    await wait();
    return { server, store, container };
  }

  it("is sent with the token its request was answered, without the spaces it was typed with", async () => {
    const { server, store, container } = await codeForm();
    const code = SIGN_IN_CODE.toLowerCase();
    typeIn(container, "Code", `${code.slice(0, 4)} ${code.slice(4)}`);
    press(container, "Sign in");
    await wait(50);
    expect(signIns(server)).toEqual([{ code: SIGN_IN_CODE.toLowerCase(), pending: "pending-1", email: "sam@example.com" }]);
    expect(store.signedIn).toBe(true);
    store.stop();
  });

  it.each(["soon", "many"] as const)("keeps working when a new code is refused as too %s, and offers the link", async (limit) => {
    const { server, store, container } = await codeForm();
    server.state.codeRefusal = limit;
    press(container, "Send a new code");
    await wait();
    expect(container.querySelector("[role=alert]")?.textContent).toBe(CODE_REFUSALS[limit]);
    typeIn(container, "Code or link from the email", SIGN_IN_CODE);
    press(container, "Sign in");
    await wait(50);
    expect(signIns(server).map((s) => s.pending)).toEqual(["pending-1"]);
    expect(store.signedIn).toBe(true);
    store.stop();
  });

  it("takes a new code's token once a new code is sent", async () => {
    const { server, store, container } = await codeForm();
    press(container, "Send a new code");
    await wait();
    typeIn(container, "Code", SIGN_IN_CODE);
    press(container, "Sign in");
    await wait(50);
    expect(signIns(server).map((s) => s.pending)).toEqual(["pending-2"]);
    store.stop();
  });

  it("says a code that took too many wrong guesses needs a new one, with the form still open", async () => {
    const { server, store, container } = await codeForm();
    server.state.codes[0].wrong = 10;
    typeIn(container, "Code", SIGN_IN_CODE);
    press(container, "Sign in");
    await wait();
    expect(container.querySelector(".error")?.textContent).toBe("Too many wrong codes. Request a new code.");
    expect(field(container, "Code")).toBeDefined();
    expect(store.signedIn).toBe(false);
    store.stop();
  });

  it("opens a link field when the first request is refused, sends no typed code from it, and signs in with the emailed link pasted into it", async () => {
    const server = fakeServer({ signIn: { github: false } });
    // A code asked for earlier, on another device.
    server.state.codes.push({ email: "sam@example.com", pending: "elsewhere", proof: "proof-earlier", wrong: 0, used: false });
    server.state.codeRefusal = "many";
    const store = new Store(memoryStorage({ server: "https://s" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await wait();
    typeIn(container, "Email", "sam@example.com");
    press(container, "Send code");
    await wait();
    expect(container.querySelector("[role=alert]")?.textContent).toBe(CODE_REFUSALS.many);
    typeIn(container, "Link from the email", SIGN_IN_CODE);
    press(container, "Sign in");
    await wait(50);
    expect(container.querySelector("[role=alert]")?.textContent).toBe("Paste the link from the email, not the code.");
    expect(signIns(server)).toEqual([]);
    typeIn(container, "Link from the email", `https://other.example/session/magic_link/${SIGN_IN_CODE}?email=Sam%40example.com&proof=proof-earlier`);
    press(container, "Sign in");
    await wait(50);
    expect(container.querySelector("[role=alert]")?.textContent).toBe("That link is for another server.");
    expect(signIns(server)).toEqual([]);
    typeIn(container, "Link from the email", ` https://s/session/magic_link/${SIGN_IN_CODE}?email=Sam%40example.com&proof=proof-earlier `);
    press(container, "Sign in");
    await wait(50);
    expect(signIns(server)).toEqual([{ code: SIGN_IN_CODE, pending: "proof-earlier", email: "Sam@example.com" }]);
    expect(store.signedIn).toBe(true);
    store.stop();
  });
});
