// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { TagMenu } from "../src/screens/tag_menu";
import { createSignal, Show } from "solid-js";
import { Dialog, DialogContent, DialogTitle } from "../src/ui/dialog";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("tag menu", () => {
  it("recolours a tag inside an editor without marking the editor as edited", async () => {
    const server = fakeServer({ tasks: [{ id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: ["home"] }] });
    // The fake server has no route for a tag update.
    const fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input as Request;
      if ((init?.method || request.method) !== "PATCH" || !/\/settings\/tags\/home$/.test(String(request.url || input))) return server.fetch(input, init);
      return Promise.resolve(new Response(JSON.stringify({ id: "home", name: "home", color: "green", uses: 1 }), { headers: { "content-type": "application/json" } }));
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    // Stands in for an editor dialog, which treats a change event as an unsaved edit.
    const editor = document.createElement("div");
    const touched = vi.fn();
    editor.addEventListener("change", touched);
    document.body.append(editor);
    render(() => <TagMenu store={store} name="home" x={0} y={0} within={editor} onOpen={() => {}} onClose={() => {}} />);

    const swatch = await vi.waitFor(() => {
      const found = editor.querySelector<HTMLButtonElement>(".tag-menu [role=radio][aria-label=Green]");
      expect(found).not.toBeNull();
      return found!;
    });
    swatch.click();
    await vi.waitFor(() => expect(store.tagColors.home).toBe("green"));
    expect(touched).not.toHaveBeenCalled();
    store.stop();
  });

  it("closes on Escape and on a press elsewhere in its dialog, and the dialog stays open", async () => {
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeServer({}).fetch });
    await store.refresh();
    const [dialog, setDialog] = createSignal(true);
    const [menu, setMenu] = createSignal(true);
    render(() => (
      <Dialog open={dialog()} onOpenChange={setDialog}>
        <DialogContent><DialogTitle>Task</DialogTitle><p id="body">Notes</p></DialogContent>
      </Dialog>
    ));
    const content = await vi.waitFor(() => document.querySelector("[role=dialog]")!);
    // Mounted apart from the dialog, as the shell does.
    render(() => <Show when={menu()}><TagMenu store={store} name="home" x={10} y={10} within={content} onOpen={() => {}} onClose={() => setMenu(false)} /></Show>);
    const open = await vi.waitFor(() => content.querySelector<HTMLElement>(".tag-menu .open")!);
    open.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => expect(menu()).toBe(false));
    expect(dialog()).toBe(true);

    setMenu(true);
    await vi.waitFor(() => expect(content.querySelector(".tag-menu")).not.toBeNull());
    document.getElementById("body")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    await vi.waitFor(() => expect(menu()).toBe(false));
    expect(dialog()).toBe(true);
    store.stop();
  });
});
