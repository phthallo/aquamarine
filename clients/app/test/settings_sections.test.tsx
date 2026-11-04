// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { settingsScreen } from "../src/screens/settings";

vi.mock("../src/platform.js", () => ({ openExternal: vi.fn(), localFs: () => null }));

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
const submit = (form: HTMLFormElement) => form.dispatchEvent(new Event("submit", { cancelable: true }));
const type = (input: HTMLInputElement, value: string) => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); };

describe("settings sections", () => {
  it("shows a new device token once and offers no sign out for the current device", async () => {
    const { el, show } = await open();
    await show("Account");
    expect(rowOf(el, "This desktop").querySelector("button")).toBeNull();

    type(rowOf(el, "New device token").querySelector("input")!, "Phone");
    submit(rowOf(el, "New device token").querySelector("form")!);
    await tick();
    expect(el.querySelector(".token")!.textContent).toBe("tok-d2");
    expect(rowOf(el, "Phone").querySelector("button")!.textContent).toBe("Sign out");
  });

  it("shows a new webhook's secret once", async () => {
    const { el, server, show } = await open();
    await show("Integrations");
    const form = el.querySelector<HTMLFormElement>("form:has(#webhook-url)")!;
    type(form.querySelector("#webhook-url")!, "https://hooks.example.com/a");
    submit(form);
    await tick();
    expect(el.querySelector(".token")!.textContent).toBe("secret-w1");
    expect(server.state.requests.find((r) => r.path === "/settings/webhooks" && r.method === "POST")!.body.events).toHaveLength(6);
  });
});
