// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { settingsScreen } from "../src/screens/settings";
import { PREFERENCE_GROUPS } from "../src/preference_fields.js";

vi.mock("../src/platform.js", () => ({ openExternal: vi.fn(), localFs: () => null }));

async function open(preferences: Record<string, unknown>) {
  const server = fakeServer({ preferences });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  return { store, el: settingsScreen(store).el };
}

const change = (input: HTMLInputElement, patch: Partial<HTMLInputElement>) => {
  Object.assign(input, patch);
  input.dispatchEvent(new Event("change"));
};

describe("settings", () => {
  it("shows a control for every preference", async () => {
    const { el } = await open({ theme: "dark", work_days: ["monday"], focus_minutes: 25, ai_enabled: false, timezone: "Europe/London", custom_css: "" });
    const labels = [...el.querySelectorAll(".row > div > label")].map((n) => n.textContent);
    for (const group of PREFERENCE_GROUPS as { name: string; fields: { key: string; label: string }[] }[]) {
      expect(el.textContent).toContain(group.name);
      for (const field of group.fields) expect(labels, field.key).toContain(field.label);
    }
    expect(el.querySelector('.segment button[aria-pressed="true"]')!.textContent).toBe("Dark");
    expect([...el.querySelectorAll<HTMLInputElement>(".checks input")].filter((i) => i.checked).length).toBe(1);
  });

  it("saves a change as soon as it is made", async () => {
    const { store, el } = await open({ work_days: ["monday"], focus_minutes: 25, routine_reminders: true });
    change(el.querySelector<HTMLInputElement>('input[type="number"]')!, { value: "40" });
    expect(store.preferences.focus_minutes).toBe(40);

    const tuesday = [...el.querySelectorAll(".checks label")].find((l) => l.textContent === "Tue")!.querySelector("input")!;
    change(tuesday, { checked: true });
    expect(store.preferences.work_days).toEqual(["monday", "tuesday"]);

    const reminders = [...el.querySelectorAll(".row")].find((r) => r.textContent!.includes("Remind me"))!.querySelector("input")!;
    change(reminders, { checked: false });
    expect(store.preferences.routine_reminders).toBe(false);
  });
});
