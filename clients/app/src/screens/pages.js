import { h, replace, attempt, debounce, note } from "../dom.js";
import { fmtRelative } from "../format.js";
import { render, properties, outline } from "../markdown.js";
import { openExternal } from "../platform.js";

export function pagesScreen(store, nav) {
  const el = h("div.page");
  function draw() {
    const list = store.pageList;
    replace(el,
      h("header", [h("h1", "Pages"), h("div.actions", h("button.btn.small", { onclick: () => nav.newPage() }, "New page"))]),
      list.length
        ? list.map((p) => h("a.page-row", { href: "#", onclick: (e) => { e.preventDefault(); nav.page(p.id); } }, [
          h("span.icon", p.icon || "▭"),
          h("span.title", p.title),
          h("span.when", fmtRelative(p.updated_at))
        ]))
        : h("div.empty", "No pages yet")
    );
  }
  draw();
  return { el, update: draw };
}

// Viewer and editor for one page. Edits save a moment after typing stops,
// like Obsidian; the toggle switches between rendered and source views.
export function pageScreen(store, nav, id) {
  const el = h("div.doc");
  let page = id ? store.pages.get(id) : { title: "", body: "" };
  let mode = id ? "read" : "edit";
  let draft = { title: page?.title || "", body: page?.body || "" };
  let state = "";
  let loading = !!id && (page == null || page.body == null);
  let saving = null;
  let dirty = false;
  let disposed = false;

  if (id && !page) {
    replace(el, h("div.empty", "This page is gone."));
    return { el };
  }

  if (loading) {
    attempt(() => store.loadPage(id)).then((ok) => {
      loading = false;
      if (ok) {
        page = store.pages.get(id);
        draft = { title: page.title, body: page.body || "" };
      }
      draw();
    });
  }

  // One request at a time: typing during a save marks the draft dirty and
  // the save runs again when the first one settles, so a new page is never
  // created twice.
  const save = debounce(() => {
    if (saving) {
      dirty = true;
      return;
    }
    const title = draft.title.trim() || "Untitled";
    const attrs = { title, body: draft.body };
    state = "Saving";
    drawState();
    saving = attempt(async () => {
      if (id) {
        page = await store.updatePage(id, attrs);
      } else {
        page = await store.createPage(title, draft.body);
        id = page.id;
        if (!disposed) nav.replace(`page/${id}`);
      }
    }).then((ok) => {
      saving = null;
      state = ok ? "Saved" : "Not saved";
      if (dirty) {
        dirty = false;
        save.flush();
      } else if (!disposed) {
        drawState();
      }
    });
  }, 800);

  function changed() {
    state = "Editing";
    drawState();
    save();
  }

  function drawState() {
    const target = el.querySelector(".save-state");
    if (target) target.textContent = state;
  }

  function openWiki(title) {
    const target = store.pageByTitle(title);
    if (target) nav.page(target.id);
    else nav.newPage(title);
  }

  function draw() {
    if (loading) {
      replace(el, h("div.empty", "Loading"));
      return;
    }
    const titleInput = h("input.title-input", { type: "text", value: draft.title, placeholder: "Untitled", spellcheck: true, readOnly: mode === "read" });
    titleInput.addEventListener("input", () => { draft.title = titleInput.value; changed(); });
    titleInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (mode === "read") setMode("edit");
        el.querySelector("textarea.body")?.focus();
      }
    });
    const toolbar = h("div.toolbar", [
      h("span.save-state", state),
      h("span.spacer"),
      page?.updated_at ? h("span", `Edited ${fmtRelative(page.updated_at)}`) : null,
      h("span.mode", [
        h("button", { "aria-pressed": mode === "read", onclick: () => setMode("read") }, "Read"),
        h("button", { "aria-pressed": mode === "edit", onclick: () => setMode("edit") }, "Edit")
      ])
    ]);

    let body;
    if (mode === "edit") {
      body = h("textarea.body", { value: draft.body, placeholder: "Write in Markdown. [[Link]] pages, #tag lines, > [!note] callouts.", spellcheck: true });
      body.addEventListener("input", () => { draft.body = body.value; changed(); });
      body.addEventListener("keydown", (e) => {
        if (e.key === "Tab") {
          e.preventDefault();
          const { selectionStart: s, selectionEnd: en } = body;
          body.setRangeText("  ", s, en, "end");
          draft.body = body.value;
          changed();
        }
      });
    } else {
      const props = properties(draft.body);
      const propList = Object.keys(props).length
        ? h("dl.properties", Object.entries(props).flatMap(([k, v]) => [h("dt", k), h("dd", v)]))
        : null;
      const prose = h("div.prose");
      prose.innerHTML = render(draft.body, { exists: (t) => store.pageByTitle(t) != null });
      prose.addEventListener("click", (e) => {
        const link = e.target.closest("a");
        if (!link) return;
        e.preventDefault();
        if (link.dataset.wiki != null) openWiki(link.dataset.wiki);
        else if (/^(https?|mailto):/.test(link.getAttribute("href") || "")) openExternal(link.href);
      });
      const heads = outline(draft.body);
      const toc = heads.length > 1
        ? h("nav.outline", heads.map((hd, i) => h("a", { href: "#", class: `l${hd.level}`, onclick: (e) => { e.preventDefault(); prose.querySelectorAll("h1,h2,h3")[i]?.scrollIntoView({ block: "start", behavior: "smooth" }); } }, hd.text)))
        : null;
      body = [propList, draft.body.trim() ? prose : h("div.empty-body", { onclick: () => setMode("edit") }, "Empty page. Click to write."), toc];
    }
    replace(el, titleInput, toolbar, body);
    if (!id) titleInput.focus();
  }

  function setMode(next) {
    if (next === mode) return;
    mode = next;
    draw();
    if (mode === "edit") el.querySelector("textarea.body")?.focus();
  }

  draw();
  return {
    el,
    dispose: () => {
      disposed = true;
      if (state === "Editing") save.flush();
    },
    shortcut(e) {
      if (e.key === "e" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        setMode(mode === "edit" ? "read" : "edit");
        return true;
      }
      if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        if (state === "Editing") save.flush();
        else note("Saved");
        return true;
      }
      return false;
    }
  };
}
