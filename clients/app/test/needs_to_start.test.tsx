// @vitest-environment jsdom
import { describe, it, expect, vi, onTestFinished, beforeEach } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import NeedsYou from "../src/screens/needs_you";
import { needsCount } from "../src/needs";
import { clearNote } from "../src/notify";
import { fireEvent } from "@solidjs/testing-library";
import type { Nav } from "../src/screens/shell";

const ENTRY = "0b6f3a52-7c1d-4e8a-9f20-5d3c8e1a7b64";
const review = { id: "w1", name: "Weekly review", enabled: true, failures: 0, last_run: null, next_run_at: null, starts: [], conditions: null, runs_on: "server" };

// A journal entry that the server wrote asked for the workflow "Weekly review".
async function open(start: () => Response, page_id: string | null = null) {
  const server = fakeServer({ needs: [{ kind: "to_start", id: ENTRY, at: "2026-11-02T08:00:00Z", workflow_id: "w1", workflow_name: "Weekly review", page_id }], workflows: [review] });
  const asked: string[] = [];
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), {
    fetch: async (url: RequestInfo | URL, init: RequestInit = {}) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/workflows/w1/run")) {
        asked.push(`run ${JSON.parse(String(init.body)).id}`);
        return start();
      }
      if (path.endsWith(`/journal/${ENTRY}/workflow`)) {
        asked.push(String(init.method));
        server.state.needs = [];
        return new Response(null, { status: 204 });
      }
      return server.fetch(url, init);
    }
  });
  await store.refresh();
  localStorage.clear();
  const el = document.body.appendChild(document.createElement("div"));
  const page = vi.fn();
  const go = vi.fn();
  const show = () => render(() => <NeedsYou store={store} nav={{ go, task: vi.fn(), ai: vi.fn(), page } as unknown as Nav} />, el);
  let dispose = show();
  onTestFinished(() => { dispose(); el.remove(); store.stop(); });
  const group = () => el.querySelector<HTMLElement>("section[aria-label='Weekly review']");
  const press = (name: string) => ([...el.querySelectorAll(".needs-open button, .needs-done button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent)!.startsWith(name))! as HTMLElement).click();
  await vi.waitFor(() => expect(group()?.textContent).toContain("Weekly review"));
  return { server, store, el, asked, group, press, page, go, leave: () => { dispose(); dispose = show(); } };
}

// A pane with room for the list and the open card, as CSS decides.
beforeEach(() => {
  const css = document.head.appendChild(document.createElement("style"));
  css.textContent = "[hidden] { display: none !important; } .needs:not([data-compact], [data-none]) { display: grid; }";
  onTestFinished(() => css.remove());
});

describe("A workflow that an entry asked for, in Needs you", () => {
  it("starts under the entry's id on Run, and says so where the focus was", async () => {
    const { store, asked, group, go } = await open(() => Response.json({ run_id: ENTRY }, { status: 202 }));
    expect(needsCount(store)).toBe(1);
    const run = group()!.querySelector<HTMLButtonElement>("[aria-label='Run Weekly review']")!;
    run.focus();
    run.click();
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Open workflow"));
    expect(document.activeElement!.closest(".needs-done")?.textContent).toBe("Started “Weekly review” Open workflow");
    expect(group()).toBeNull();
    expect(asked).toEqual([`run ${ENTRY}`]);
    expect(needsCount(store)).toBe(0);
    fireEvent.click(document.activeElement!, { detail: 1 });
    expect(go).toHaveBeenCalledWith("workflows?workflow=w1");
  });

  it("says the day it was asked for, which opens the entry's note", async () => {
    const { group, press, page } = await open(() => Response.json({}), "p1");
    await vi.waitFor(() => expect(group()!.querySelector("[aria-label='Asked yesterday, open the note']")?.textContent).toBe("Asked yesterday"));
    press("Asked");
    expect(page).toHaveBeenCalledWith("p1");
  });

  it("opens nothing when this device doesn't have the note", async () => {
    const { group } = await open(() => Response.json({}), "gone");
    await vi.waitFor(() => expect(group()!.querySelector("span.needs-detail")?.textContent).toBe("Asked yesterday"));
    expect(group()!.querySelector("[aria-label$='open the note']")).toBeNull();
  });

  it("stays when the start fails and the server still has the request", async () => {
    const { asked, group, press } = await open(() => Response.json({ error: "This workflow is already running." }, { status: 409 }));
    onTestFinished(clearNote);
    press("Run");
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("This workflow is already running."));
    expect(asked).toHaveLength(1);
    expect(group()).toBeTruthy();
  });

  it("is dismissed on the server only once the tab is left, so Undo brings it back", async () => {
    const { store, asked, group, press, leave } = await open(() => Response.json({}));
    press("Dismiss");
    await vi.waitFor(() => expect(needsCount(store)).toBe(0));
    press("Undo");
    await vi.waitFor(() => expect(needsCount(store)).toBe(1));
    expect(asked).toEqual([]);

    press("Dismiss");
    await vi.waitFor(() => expect(needsCount(store)).toBe(0));
    leave();
    await vi.waitFor(() => expect(asked).toEqual(["DELETE"]));
    await vi.waitFor(() => expect(group()).toBeNull());
  });
});
