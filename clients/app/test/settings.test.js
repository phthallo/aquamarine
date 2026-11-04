// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { settingsScreen } from "../src/screens/settings.js";
import { PREFERENCE_GROUPS } from "views/preference_fields";

vi.mock("../src/platform.js", () => ({ openExternal: vi.fn() }));

function fakeStore(preferences) {
  return {
    preferences,
    pref(key) { return String(preferences[key] ?? ""); },
    updatePreferences: vi.fn(async (patch) => Object.assign(preferences, patch)),
    workspaceName: "Personal", userName: "Ada", accounts: [{ id: "a1", name: "Personal" }], accountId: "a1",
    server: "https://s", syncedAt: null, syncing: false, error: null
  };
}

describe("settings", () => {
  it("shows a control for every preference", () => {
    const store = fakeStore({ theme: "dark", work_days: ["monday"], focus_minutes: 25, ai_enabled: false, timezone: "Europe/London", custom_css: "" });
    const { el } = settingsScreen(store);
    const labels = [...el.querySelectorAll(".row > div > label")].map((n) => n.textContent);
    for (const group of PREFERENCE_GROUPS) {
      expect(el.textContent).toContain(group.name);
      for (const field of group.fields) expect(labels, field.key).toContain(field.label);
    }
    expect(el.querySelector('.segment button[aria-pressed="true"]').textContent).toBe("Dark");
    expect(el.querySelector('select option[selected]')?.value || el.querySelector("select").value).toBeTruthy();
    expect([...el.querySelectorAll(".checks input")].filter((i) => i.checked).length).toBe(1);
  });

  it("saves a change as soon as it is made", () => {
    const store = fakeStore({ work_days: ["monday"], focus_minutes: 25, routine_reminders: true });
    const { el } = settingsScreen(store);
    el.querySelector('input[type="number"]').value = "40";
    el.querySelector('input[type="number"]').dispatchEvent(new Event("change"));
    expect(store.updatePreferences).toHaveBeenCalledWith({ focus_minutes: 40 });

    const tuesday = [...el.querySelectorAll(".checks label")].find((l) => l.textContent === "Tue").querySelector("input");
    tuesday.checked = true;
    tuesday.dispatchEvent(new Event("change"));
    expect(store.updatePreferences).toHaveBeenCalledWith({ work_days: ["monday", "tuesday"] });

    const reminders = [...el.querySelectorAll(".row")].find((r) => r.textContent.includes("Remind me")).querySelector("input");
    reminders.checked = false;
    reminders.dispatchEvent(new Event("change"));
    expect(store.updatePreferences).toHaveBeenCalledWith({ routine_reminders: false });
  });
});
