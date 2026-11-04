// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function button(root: HTMLElement, text: string) {
  const found = [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
  if (!found) throw new Error(`no button "${text}"`);
  return found;
}

function type(root: HTMLElement, label: string, value: string) {
  const input = [...root.querySelectorAll("label")].find((l) => l.textContent === label)?.control as HTMLInputElement;
  fireEvent.input(input, { target: { value } });
  return input;
}

afterEach(() => {
  cleanup();
  document.getElementById("note")?.remove();
  location.hash = "";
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
    expect(document.getElementById("note")?.textContent).toBe("That code is wrong");
    expect(store.signedIn).toBe(false);

    type(container, "Code", "123456");
    fireEvent.click(button(container, "Sign in"));
    await wait(50);
    expect(store.accountId).toBe("a1");
    expect(container.querySelector(".side .workspace .name")?.textContent).toBe("Personal");
    expect(container.querySelector(".side nav a[aria-current=page]")?.textContent).toContain("Today");
    store.stop();
  });

  it("signs a new user in through GitHub and asks for a name", async () => {
    const server = fakeServer({ newUser: true, signIn: { email: false }, githubReady: 0 });
    const store = new Store(memoryStorage({ server: "https://s" }), { fetch: server.fetch });
    const { container } = render(() => <App store={store} />);
    await wait();
    expect(container.querySelector(".code")?.textContent).toBe("ABCD-1234");
    // The device code's one second interval plus the second the client adds.
    await wait(2100);
    expect(container.textContent).toContain("What should we call you?");

    type(container, "Name", "Sam");
    fireEvent.click(button(container, "Continue"));
    await wait(50);
    expect(container.querySelector(".side .workspace .name")?.textContent).toBe("Personal");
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
    expect(menu?.textContent).toContain("Personal ✓");
    fireEvent.click(button(menu as HTMLElement, "Close"));
    // Kobalte unmounts the dialog after its exit animation, which jsdom never runs.
    const end = new Event("animationend");
    Object.defineProperty(end, "animationName", { value: "" });
    menu!.dispatchEvent(end);
    await wait();
    expect(document.querySelector("[role=dialog]")).toBeNull();

    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    await wait();
    const palette = document.querySelector(".palette");
    expect(palette).not.toBeNull();
    fireEvent.input(palette!.querySelector("input")!, { target: { value: "hom" } });
    const rows = () => [...palette!.querySelectorAll("li")].map((li) => li.textContent);
    expect(rows()).toEqual(["▭HomePage"]);
    // Few local matches: the server's search adds what the store does not hold, without repeating the page.
    await wait(300);
    expect(rows()).toEqual(["▭HomePage", "●Home insuranceDone"]);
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
});
