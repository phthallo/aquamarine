// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { TagMenu } from "../src/screens/tag_menu";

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
});
