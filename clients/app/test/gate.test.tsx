// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";
import { About } from "../src/screens/settings/about";

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

const field = (root: HTMLElement, label: string) =>
  [...root.querySelectorAll("label")].find((l) => l.textContent === label)?.control as HTMLInputElement;

const buttons = (root: HTMLElement) => [...root.querySelectorAll("button")].map((b) => b.textContent?.trim());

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
    ["http://nas.local", false]
  ])("%s shows the warning under the field: %s", (address, shown) => {
    const store = new Store(memoryStorage({}), { fetch: fakeServer().fetch });
    const { container } = render(() => <App store={store} />);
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

describe("sign-in gate", () => {
  it("checks the server once when Enter is pressed again during the check", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({}), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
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
});
