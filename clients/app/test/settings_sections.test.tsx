// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { settingsScreen } from "../src/screens/settings";

vi.mock("../src/platform.js", () => ({ openExternal: vi.fn(), localFs: () => null, inTauri: () => false }));

const tick = () => new Promise((r) => setTimeout(r, 0));

async function open() {
  const server = fakeServer();
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const el = settingsScreen(store).el;
  // Solid delivers input events through the document.
  document.body.append(el);
  await tick();
  const show = async (tab: string) => {
    [...el.querySelectorAll<HTMLElement>("[role=tab]")].find((t) => t.textContent === tab)!.click();
    await tick();
  };
  return { server, el, show };
}

const rowOf = (el: HTMLElement, text: string) => [...el.querySelectorAll<HTMLElement>(".row")].find((r) => r.querySelector("label")?.textContent === text)!;
const button = (el: HTMLElement, text: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text)!;
const submit = (form: HTMLFormElement) => form.dispatchEvent(new Event("submit", { cancelable: true }));
const type = (input: HTMLInputElement, value: string) => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); };

describe("settings sections", () => {
  it("shows a new device token once and offers no sign out for the current device", async () => {
    const { el, show } = await open();
    await show("Account");
    expect(rowOf(el, "This desktop").querySelector("button")).toBeNull();

    button(el, "Add device token").click();
    type(rowOf(el, "New device token").querySelector("input")!, "Phone");
    submit(rowOf(el, "New device token").querySelector("form")!);
    await tick();
    expect(el.querySelector(".token")!.textContent).toBe("tok-d2");
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    el.querySelector<HTMLButtonElement>(".secret button")!.click();
    expect(writeText).toHaveBeenCalledWith("tok-d2");
    vi.unstubAllGlobals();
    expect(rowOf(el, "Phone").querySelector("button")!.textContent).toBe("Sign out");
  });

  it("shows a new webhook's secret once", async () => {
    const { el, server, show } = await open();
    await show("Developer");
    button(el, "Add webhook").click();
    const form = el.querySelector<HTMLFormElement>("form:has(#webhook-url)")!;
    type(form.querySelector("#webhook-url")!, "https://hooks.example.com/a");
    submit(form);
    await tick();
    expect(el.querySelector(".token")!.textContent).toBe("secret-w1");
    expect(server.state.requests.find((r) => r.path === "/settings/webhooks" && r.method === "POST")!.body.events).toHaveLength(6);
  });

  it("shows what an import will do and sends nothing until it is confirmed", async () => {
    const { el, server, show } = await open();
    await show("Data");
    const input = rowOf(el, "Markdown zip or files").querySelector<HTMLInputElement>("input[type=file]")!;
    // jsdom's File has no arrayBuffer().
    const file = (part: string | Uint8Array<ArrayBuffer>, name: string) => Object.assign(new File([part], name), {
      arrayBuffer: () => Promise.resolve(typeof part === "string" ? new TextEncoder().encode(part).buffer : part.buffer)
    });
    const files = [file("# Hello\n\nSee [[Other]]", "Home.md"), file("new", "Ideas.md"), file(new Uint8Array([0xff]), "Bad.md")];
    Object.defineProperty(input, "files", { value: files, configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector(".import-plan")).not.toBeNull());
    const dialog = document.querySelector<HTMLElement>(".import-plan")!;
    expect([...dialog.querySelectorAll("tbody tr")].map((r) => [...r.querySelectorAll("td")].map((c) => c.textContent))).toEqual([
      ["Bad.md", "Skipped: not UTF-8 text"], ["Home.md", "Unchanged"], ["Ideas.md", "New note"]
    ]);
    expect(dialog.textContent).toContain("1 new note, 1 unchanged, 1 skipped.");
    expect(server.state.requests.some((r) => r.path === "/settings/import")).toBe(false);
    expect(server.state.pages.map((p: { title: string }) => p.title)).toEqual(["Home"]);

    [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Import")!.click();
    await vi.waitFor(() => expect(server.state.requests.some((r) => r.path === "/settings/import")).toBe(true));
    const sent = server.state.requests.find((r) => r.path === "/settings/import")!.body as FormData;
    expect(sent.getAll("notes[]").map((f) => (f as File).name)).toEqual(["Home.md", "Ideas.md", "Bad.md"]);
    // The server passes over Bad.md without counting it; the result still does.
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("1 skipped."));
  });
});
