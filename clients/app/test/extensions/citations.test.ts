// @vitest-environment jsdom
// The community References extension, run by the real host against the fake
// server: looking a work up by DOI, ISBN or address, the label notes show,
// cite keys, BibTeX and deleting with Undo.
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { Store } from "../../src/store";
import { fakeServer, memoryStorage } from "../fake_server.js";
import { ExtensionHost } from "../../src/extensions/host";
import { inlineSandbox } from "../../src/extensions/sandbox";
import { linkPill } from "../../src/links";

vi.mock("../../src/platform.js", () => ({ openExternal: vi.fn(), localFs: () => null, inTauri: () => false, clientKind: () => "web" }));

const COMMUNITY = resolve(fileURLToPath(import.meta.url), "../../../../../community");
const settle = () => new Promise((r) => setTimeout(r, 0));

function communityFetch(url: string) {
  const path = new URL(url).pathname.replace(/^\/extensions\//, "");
  try {
    return Promise.resolve(new Response(readFileSync(resolve(COMMUNITY, path), "utf8"), { status: 200 }));
  } catch {
    return Promise.resolve(new Response("not here", { status: 404 }));
  }
}

// What the server's web.read answers, by address; trimmed copies of real
// Crossref and Open Library answers.
const WEB: Record<string, Record<string, unknown>> = {
  "https://api.crossref.org/works/10.1038%2F171737a0": {
    data: { message: {
      type: "journal-article", title: ["Molecular Structure of Nucleic Acids: A Structure for Deoxyribose Nucleic Acid"],
      author: [{ given: "J. D.", family: "Watson" }, { given: "F. H. C.", family: "Crick" }],
      issued: { "date-parts": [[1953, 4, 25]] }, "container-title": ["Nature"], volume: "171", issue: "4356", page: "737-738",
      publisher: "Springer Science and Business Media LLC", URL: "https://doi.org/10.1038/171737a0"
    } }
  },
  "https://openlibrary.org/api/books?bibkeys=ISBN:9781526622426&format=json&jscmd=data": {
    data: { "ISBN:9781526622426": { title: "Piranesi", authors: [{ name: "Susanna Clarke" }], publish_date: "2021", publishers: [{ name: "Bloomsbury" }] } }
  },
  "https://example.com/post": {
    title: "A post\u200b about <b>cells</b>", author: "Ana Lima", site_name: "Example", published: "2026-05-01T00:00:00Z", canonical: "https://example.com/post", url: "https://example.com/post"
  },
  "https://example.com/reef": {
    title: "Reef counts", author: "Mary Jane Hale", site_name: "Example", published: "2021-05-01", url: "https://example.com/reef",
    items: [{ "@graph": [
      { "@type": "Article", author: [{ "@id": "#mary" }, { "@type": "Person", givenName: "Kenji", familyName: "Ito" }, { "@type": "Organization", name: "Reef Survey Group" }] },
      { "@type": "Person", "@id": "#mary", name: "Mary Jane Hale" }
    ] }]
  }
};

async function refs() {
  const server = fakeServer();
  const reads: string[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    if (new URL(url).pathname === "/api/v1/web/read") {
      const body = JSON.parse(String(init?.body));
      reads.push(body.url);
      const page = WEB[body.url];
      return page ? new Response(JSON.stringify({ as: body.as, url: body.url, untrusted: true, ...page }), { status: 200 }) : new Response(JSON.stringify({ error: "This page could not be read." }), { status: 422 });
    }
    return server.fetch(url, init);
  }) as typeof fetch;
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fetchFn });
  await store.refresh();
  const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
  await host.load();
  await host.install((await host.index()).find((e) => e.id === "citations")!);
  await host.enable("citations");
  await settle();
  await settle();
  const records = () => server.state.records.filter((r: any) => r.extension_id === "citations");
  const act = (name: string, data: Record<string, unknown>, path = "") => host.viewAction("citations", "citations", name, data, path);
  // Looks the input up, then saves the form as the lookup filled it.
  const lookUpAndSave = async (input: string) => {
    await act("lookup", { lookup: input }, "new");
    const div = document.createElement("div");
    div.innerHTML = await host.renderView("citations", "citations", "new/edit");
    const fields: Record<string, unknown> = {};
    for (const el of div.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input[name], textarea[name], select[name]")) fields[el.name] = el.value;
    return act("save", fields, "new/edit");
  };
  return { server, store, host, records, reads, act, lookUpAndSave };
}

describe("references extension", () => {
  it.each([
    ["a DOI inside an address", "https://doi.org/10.1038/171737a0.", {
      type: "article", title: "Molecular Structure of Nucleic Acids: A Structure for Deoxyribose Nucleic Acid", authors: ["Watson, J. D.", "Crick, F. H. C."],
      year: 1953, container: "Nature", volume: "171", issue: "4356", pages: "737-738", doi: "10.1038/171737a0", label: "Watson and Crick 1953", key: "watson1953molecular"
    }],
    ["an ISBN with dashes", "978-1-5266-2242-6", { type: "book", title: "Piranesi", authors: ["Clarke, Susanna"], year: 2021, publisher: "Bloomsbury", isbn: "9781526622426", label: "Clarke 2021", key: "clarke2021piranesi" }],
    ["a web address, with the page's hidden characters and markup dropped", "https://example.com/post", { type: "web", title: "A post about cells", authors: ["Ana Lima"], year: 2026, container: "Example", url: "https://example.com/post", label: "Lima 2026", key: "lima2026post" }],
    ["a web address whose data says which authors are people", "https://example.com/reef", { type: "web", authors: ["Hale, Mary Jane", "Ito, Kenji", "Reef Survey Group"], label: "Hale et al. 2021" }]
  ])("fills the form from %s", async (_label, input, expected) => {
    const s = await refs();
    const outcome = await s.lookUpAndSave(input);
    expect(s.records().map((r: any) => r.data)).toEqual([expect.objectContaining(expected)]);
    expect(outcome.path).toBe(s.records()[0].id);
  });

  it("says why a lookup found nothing, and reads nothing for text that is no DOI, ISBN or address", async () => {
    const s = await refs();
    await s.act("lookup", { lookup: "10.9999/missing" }, "new");
    const div = document.createElement("div");
    div.innerHTML = await s.host.renderView("citations", "citations", "new");
    expect(div.textContent).toContain("This page could not be read.");

    await s.act("lookup", { lookup: "the double helix paper" }, "new");
    div.innerHTML = await s.host.renderView("citations", "citations", "new");
    expect(div.textContent).toContain("Enter a DOI, an ISBN or an address starting with https://.");
    expect(s.reads).toEqual(["https://api.crossref.org/works/10.9999%2Fmissing"]);
  });

  it("names a work in notes by its label, gives an MCP-added work a free key, and exports BibTeX", async () => {
    const s = await refs();
    await s.lookUpAndSave("10.1038/171737a0");
    // As refs_add would store it: no label, no key.
    const id = crypto.randomUUID();
    s.server.state.records.push({ id, extension_id: "citations", collection: "refs", data: { type: "article", title: "Molecular structure of deoxypentose nucleic acids", authors: ["Wilkins, M. H. F.", "Stokes, A. R.", "Wilson, H. R."], year: 1953, container: "Nature" }, tags: [] });
    await s.host.renderView("citations", "citations", "");
    expect(s.records().find((r: any) => r.id === id)!.data).toMatchObject({ label: "Wilkins et al. 1953", key: "wilkins1953molecular" });
    expect(await linkPill(s.store, `citations/${id}`)).toEqual({ text: "Wilkins et al. 1953", icon: "book" });
    expect(s.host.references().find((r) => r.extensionId === "citations")).toMatchObject({ prefix: "~", keyword: "cite" });

    const div = document.createElement("div");
    div.innerHTML = await s.host.renderView("citations", "citations", "bibtex");
    expect(div.querySelector("textarea")!.value).toBe([
      "@article{watson1953molecular,",
      "  author = {Watson, J. D. and Crick, F. H. C.},",
      "  title = {{Molecular Structure of Nucleic Acids: A Structure for Deoxyribose Nucleic Acid}},",
      "  journal = {Nature},",
      "  publisher = {Springer Science and Business Media LLC},",
      "  year = {1953},",
      "  volume = {171},",
      "  number = {4356},",
      "  pages = {737--738},",
      "  doi = {10.1038/171737a0},",
      "  url = {https://doi.org/10.1038/171737a0}",
      "}",
      "",
      "@article{wilkins1953molecular,",
      "  author = {Wilkins, M. H. F. and Stokes, A. R. and Wilson, H. R.},",
      "  title = {{Molecular structure of deoxypentose nucleic acids}},",
      "  journal = {Nature},",
      "  year = {1953}",
      "}"
    ].join("\n"));
  });

  it.each([
    ["an article", { type: "article", title: "Molecular structure of nucleic acids", authors: ["Watson, J.D.", "Crick, Francis Harry"], year: 1953, container: "Nature", volume: "171", issue: "4356", pages: "737--738", publisher: "Springer", doi: "10.1038/171737a0" },
      "Watson, J. D., & Crick, F. H. (1953). Molecular structure of nucleic acids. Nature, 171(4356), 737–738. https://doi.org/10.1038/171737a0", ["Nature", "171"]],
    ["a chapter", { type: "chapter", title: "Why sleep?", authors: ["Dupont, Jean-Paul"], container: "The night", pages: "3-9", publisher: "Example Press" },
      "Dupont, J.-P. (n.d.). Why sleep? In The night (pp. 3–9). Example Press.", ["The night"]],
    ["a page with no author", { type: "web", title: "Opening hours", year: 2026, container: "Example", url: "https://example.com/hours" },
      "Opening hours. (2026). Example. https://example.com/hours", ["Opening hours."]],
    ["a book by more than 20 authors", { type: "book", title: "Many hands", authors: Array.from({ length: 22 }, (_, i) => `Author${i + 1}, A.`), year: 2020 },
      `${Array.from({ length: 19 }, (_, i) => `Author${i + 1}, A.`).join(", ")}, … Author22, A. (2020). Many hands.`, ["Many hands."]]
  ])("cites %s in APA style, and Copy takes the same words", async (_label, data, text, italics) => {
    const s = await refs();
    const id = crypto.randomUUID();
    s.server.state.records.push({ id, extension_id: "citations", collection: "refs", data: { label: "A work", key: "work", ...data }, tags: [] });
    const div = document.createElement("div");
    div.innerHTML = await s.host.renderView("citations", "citations", id);
    const section = [...div.querySelectorAll("section")].find((e) => e.querySelector("h2")?.textContent === "APA citation")!;
    expect(section.querySelector("p")!.textContent!.trim()).toBe(text);
    expect([...section.querySelectorAll("em")].map((e) => e.textContent)).toEqual(italics);
    expect([...section.querySelectorAll("button")].map((b) => [b.textContent, b.dataset.value])).toEqual([["Copy", text]]);
  });

  it("deletes a reference at once, and Undo brings it back with its id", async () => {
    const s = await refs();
    await s.lookUpAndSave("978-1-5266-2242-6");
    const [before] = s.records();
    const outcome = await s.act("delete", { value: before.id }, before.id);
    expect(s.records()).toEqual([]);
    const undo = (outcome.toast as { undo: { action: string; value: string } }).undo;
    await s.host.viewAction("citations", "citations", undo.action, { value: undo.value }, "");
    expect(s.records()).toEqual([expect.objectContaining({ id: before.id, data: before.data })]);
  });
});
