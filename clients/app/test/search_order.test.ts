import { describe, expect, it } from "vitest";
import { closeMatches } from "../src/close_matches";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import tables from "../../../crates/aquamarine-contract/tests/cases/search_order.json";

// The device has the text of the notes it has opened, so each is opened here.
async function open(options: { pages: { id: string; [key: string]: unknown }[]; [key: string]: unknown }) {
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeServer(options).fetch });
  await store.refresh();
  for (const page of options.pages) await store.loadPage(page.id);
  return store;
}

// Made in the table's order, so newest first is the wrong order.
const at = (i: number) => `2026-11-01T10:0${i}:00Z`;
const cases = tables.flatMap((table) => table.queries.map((query) => ({ query, table })));

describe("search on this device", () => {
  // The server's search is checked with the same tables (workspace/search-words).
  it.each(cases)("finds the records that hold every word of $query, after those that hold all of it, or else what comes close", async ({ query, table }) => {
    const rows = [...table.found, ...table.missing];
    const store = await open({
      pages: rows.map((r, i) => ({ id: `n${i}`, kind: "page", title: r.title, body: r.text, updated_at: at(i) })),
      tasks: rows.map((r, i) => ({ id: `t${i}`, title: r.title, notes: r.text, status: "inbox", position: i, tags: [], updated_at: at(i) })),
      // Shown today, which the device keeps the events of.
      today: "2026-11-03",
      events: rows.map((r, i) => ({ id: `e${i}`, title: r.title, location: r.text, starts_at: `2026-11-03T10:0${i}:00`, ends_at: "2026-11-03T11:00:00" })),
      projects: rows.map((r, i) => ({ id: `p${i}`, name: r.title, other_names: r.text ? [r.text] : [], position: i }))
    });
    const exact = store.localSearch(query);
    const close = await closeMatches(store, query, {}, () => true, true);
    expect(!!close).toBe(!!table.close);
    const found = close ?? exact;
    const want = table.found.map((r) => r.title);
    expect(found.pages.map((p) => p.title)).toEqual(want);
    expect(found.tasks.map((t) => t.title)).toEqual(want);
    expect(found.events.map((e) => e.title)).toEqual(want);
    // A project's other names are its text.
    expect(found.projects.map((p) => p.name)).toEqual(want);
    store.stop();
  });

  it("leaves out the punctuation after a word", async () => {
    const store = await open({ pages: [{ id: "n1", kind: "page", title: "Friday dentist", body: "" }, { id: "n2", kind: "page", title: "C++ notes", body: "" }, { id: "n3", kind: "page", title: "C notes", body: "" }] });
    expect(store.localSearch("dentist, friday").pages.map((p) => p.id)).toEqual(["n1"]);
    expect(store.localSearch("notes c++").pages.map((p) => p.id)).toEqual(["n2"]);
    store.stop();
  });
});
