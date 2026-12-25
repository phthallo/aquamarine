// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { createSignal } from "solid-js";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import type { Api } from "../src/api";
import { Store } from "../src/store";
import type { PublicationKind, PublicationOptions, PublicationSettings } from "../src/types";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { ExtensionHost } from "../src/extensions/host";
import { registerHost } from "../src/extensions/hosts";
import { inlineSandbox } from "../src/extensions/sandbox";
import { PublishButton } from "../src/screens/publish";
import { PublishKind } from "../src/screens/publish_kind";

afterEach(cleanup);

describe("publish panel", () => {
  it("shows a failed load with Try again instead of a blank panel, and loads on retry", async () => {
    const server = fakeServer({ pages: [{ id: "p1", title: "Home", body: "Hi", icon: null, updated_at: "2026-11-01T10:00:00Z" }] });
    let down = true;
    const fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String((input as Request).url || input), "https://s").pathname;
      if (down && /\/publication\/check$/.test(path)) {
        return Promise.resolve(new Response(JSON.stringify({ error: "The server could not be reached" }), { status: 500, headers: { "content-type": "application/json" } }));
      }
      return server.fetch(input, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    let open = () => {};
    render(() => <PublishButton store={store} page={store.pages.get("p1")!} register={(fn) => (open = fn)} />);
    open();

    const panel = () => document.querySelector(".publish-panel");
    await vi.waitFor(() => expect(panel()?.querySelector("[role=alert]")?.textContent).toContain("The server had a problem. Try again in a minute."));
    expect(panel()!.textContent).not.toContain("Not published");

    down = false;
    [...panel()!.querySelectorAll("button")].find((b) => b.textContent === "Try again")!.click();
    await vi.waitFor(() => expect(panel()?.textContent).toContain("Not published"));
    store.stop();
  });

  it("lets a public note that may no longer be published be unpublished", async () => {
    const refusal = "This note is a copy of a web page, so it can't be published.";
    const server = fakeServer({ pages: [{ id: "p1", title: "Clip", body: "---\nsource: \"https://example.com/tides\"\nuntrusted: true\n---\n\nHi\n", icon: null, updated_at: "2026-11-01T10:00:00Z" }] });
    let refuses = false;
    const fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String((input as Request).url || input), "https://s").pathname;
      if (refuses && /\/publication\/check$/.test(path)) {
        return Promise.resolve(new Response(JSON.stringify({ error: refusal }), { status: 422, headers: { "content-type": "application/json" } }));
      }
      return server.fetch(input, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    let open = () => {};
    render(() => <PublishButton store={store} page={store.pages.get("p1")!} register={(fn) => (open = fn)} />);
    open();
    const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(".publish-panel button")].find((b) => b.textContent === label);
    await vi.waitFor(() => expect(button("Publish")?.disabled).toBe(false));
    refuses = true;
    button("Publish")!.click();
    await vi.waitFor(() => expect(document.querySelector(".publish-panel")?.textContent).toContain(refusal));
    expect(button("Republish")!.disabled).toBe(true);
    button("Unpublish")!.click();
    await vi.waitFor(() => expect(store.pages.get("p1")!.publication?.live).toBe(false));
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("Unpublished"));
    expect(document.querySelector("#note button")?.textContent ?? "").not.toContain("Undo");
    store.stop();
  });

  it("unpublishes with Undo, which publishes the page again at the same address", async () => {
    const server = fakeServer({ pages: [{ id: "p1", title: "Home", body: "Hi", icon: null, updated_at: "2026-11-01T10:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    let open = () => {};
    render(() => <PublishButton store={store} page={store.pages.get("p1")!} register={(fn) => (open = fn)} />);
    open();
    const click = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(".publish-panel button")].find((b) => b.textContent === label)!.click();
    await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>(".publish-actions button:last-child")?.disabled).toBe(false));
    click("Publish");
    await vi.waitFor(() => expect(store.pages.get("p1")!.publication?.live).toBe(true));
    click("Unpublish");
    await vi.waitFor(() => expect(store.pages.get("p1")!.publication?.live).toBe(false));
    expect(document.getElementById("note")!.textContent).toContain("Unpublished");

    document.querySelector<HTMLButtonElement>("#note button")!.click();
    await vi.waitFor(() => expect(store.pages.get("p1")!.publication).toMatchObject({ live: true, path: "/p/home-abc123" }));
    await vi.waitFor(() => expect(document.querySelector(".publish-state strong")?.textContent).toBe("Published"));
    store.stop();
  });

  it("says when a published form is closed, also after a setting changes", async () => {
    const publication = { path: "/p/party-abc123", live: true, stale: false, closed: true, published_at: "2026-11-03T12:00:00Z" };
    const server = fakeServer({ pages: [{ id: "p1", title: "Party", body: "Hi", icon: null, updated_at: "2026-11-01T10:00:00Z", publication }] });
    let saved: { display: object } | undefined;
    const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String((input as Request).url || input), "https://s").pathname;
      if (!/\/publication$/.test(path)) return server.fetch(input, init);
      if (init?.method === "PATCH") saved = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ id: "pub1", kind: "form", options: {}, replacement_fields: ["Song", "Diet"], ...saved, ...publication, ...(init?.method === "DELETE" && { live: false, taken_down_at: "2026-11-04T12:00:00Z", takedown_reason: "unpublished" }) }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    render(() => <PublishButton store={store} page={store.pages.get("p1")!} />);
    const globe = document.querySelector<HTMLButtonElement>(".publish-trigger")!;
    expect(globe.title).toBe("Form closed");
    globe.click();
    const state = () => document.querySelector(".publish-state strong")?.textContent;
    await vi.waitFor(() => expect(state()).toBe("Form closed"));
    await vi.waitFor(() => expect(document.querySelector(".publish-kind")?.textContent).toContain("it asks for: Song, Diet"));

    const author = () => [...document.querySelectorAll<HTMLButtonElement>(".publish-pills button")].find((b) => b.textContent === "Author")!;
    await vi.waitFor(() => expect(author().getAttribute("aria-pressed")).toBe("true"));
    author().click();
    await vi.waitFor(() => expect(author().getAttribute("aria-pressed")).toBe("false"));
    expect(saved).toEqual({ display: { author: false } });
    expect(state()).toBe("Form closed");
    expect(globe.title).toBe("Form closed");

    // Publishing again would be refused, or give the form other fields.
    [...document.querySelectorAll<HTMLButtonElement>(".publish-panel button")].find((b) => b.textContent === "Unpublish")!.click();
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("Unpublished"));
    expect(document.querySelector("#note button")?.textContent ?? "").not.toContain("Undo");
    store.stop();
  });

  it("offers a form only the collections it can add to, and asks for another when its own stops being one", async () => {
    const installs = [
      { extension_id: "people", name: "People", collections: ["debts", "people"], form_collections: ["people"], encrypted_collections: {} },
      { extension_id: "rsvp", name: "RSVP", collections: ["guests"], form_collections: ["guests"], encrypted_collections: {} }
    ];
    const api = { get: () => Promise.resolve(installs) } as unknown as Api;
    const change = vi.fn((_: PublicationSettings) => Promise.resolve(true));
    const [saved, setSaved] = createSignal<PublicationOptions>({});
    const [kind, setKind] = createSignal<PublicationKind>("page");
    render(() => <PublishKind api={api} kind={kind()} options={saved()} registered="" change={change} />);
    const type = document.querySelector<HTMLSelectElement>("#publish-kind")!;
    await vi.waitFor(() => expect(type.querySelector<HTMLOptionElement>("[value=form]")!.disabled).toBe(false));
    fireEvent.change(type, { target: { value: "form" } });
    expect(change).toHaveBeenLastCalledWith({ kind: "form", options: { extension_id: "people", collection: "people" } });

    setSaved({ extension_id: "people", collection: "debts" });
    setKind("form");
    const collection = document.querySelector<HTMLSelectElement>("#publish-collection")!;
    expect([...collection.options].map((o) => o.text)).toEqual(["Choose a collection", "People: people", "RSVP: guests"]);
    expect(collection.selectedOptions[0].text).toBe("Choose a collection");
    fireEvent.change(collection, { target: { value: "rsvp/guests" } });
    expect(change).toHaveBeenLastCalledWith({ kind: "form", options: { extension_id: "rsvp", collection: "guests" } });
  });

  it("follows an extension's update while it is open, and shows the last list until the new one is here", async () => {
    const publication = { path: "/p/home", live: true, stale: false, closed: true, published_at: "2026-11-03T12:00:00Z" };
    const server = fakeServer({
      preferences: { extensions: { rsvp: { scopes: [], source: "official" } } },
      pages: [{ id: "p1", title: "Home", body: "Hi", icon: null, updated_at: "2026-11-01T10:00:00Z", publication }]
    });
    const held = () => { let open = () => {}; const wait = new Promise<void>((resolve) => { open = resolve; }); return { wait, open }; };
    const update = held();
    const list = held();
    let updated = false;
    const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String((input as Request).url || input), "https://s").pathname;
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      if (/\/publication$/.test(path)) return json({ id: "pub1", kind: "form", options: { extension_id: "rsvp", collection: "guests" }, replacement_fields: updated ? ["Song", "Diet"] : ["Song"], ...publication });
      if (/\/extensions\/rsvp$/.test(path) && init?.method === "PUT") { await update.wait; updated = true; }
      if (!/\/extensions$/.test(path)) return server.fetch(input, init);
      if (updated) await list.wait;
      return json([{ extension_id: "rsvp", name: "RSVP", form_collections: updated ? ["guests", "songs"] : ["guests"] }]);
    };
    const manifest = { id: "rsvp", name: "RSVP", version: "1.1.0", minAppVersion: "0.1.0", description: "Answers", collections: { guests: { schema: { type: "object", properties: {} } }, songs: { schema: { type: "object", properties: {} } } } };
    const store = new Store(memoryStorage({
      server: "https://s", token: "tok", account: "a1", "ext_installed:a1": '["rsvp"]', "ext_enabled:a1": '["rsvp"]', "ext_token:a1:rsvp": "t", "ext_registered:a1:rsvp": "1.0.0",
      "ext:a1:rsvp": JSON.stringify({ manifest, code: "", official: true })
    }), { fetch });
    await store.refresh();
    const host = new ExtensionHost(store, { fetch: async () => new Response("down", { status: 503 }), sandbox: inlineSandbox });
    registerHost(store, host);
    await host.load();
    render(() => <PublishButton store={store} page={store.pages.get("p1")!} />);
    document.querySelector<HTMLButtonElement>(".publish-trigger")!.click();
    const listed = () => [...document.querySelector<HTMLSelectElement>("#publish-collection")?.options ?? []].map((o) => o.text);
    await vi.waitFor(() => expect(listed()).toEqual(["RSVP: guests"]));

    update.open();
    await vi.waitFor(() => expect(document.querySelector(".publish-kind")?.textContent).toContain("it asks for: Song, Diet"));
    expect(listed()).toEqual(["RSVP: guests"]);
    list.open();
    await vi.waitFor(() => expect(listed()).toEqual(["RSVP: guests", "RSVP: songs"]));
    store.stop();
  });
});
