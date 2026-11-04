import { createSignal, createEffect, createMemo, onCleanup, onMount, For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { Page } from "../types";
import { Button } from "~/ui/button";
import { attempt, note } from "../notify";
import { fmtRelative } from "../format";
import { draggable } from "../dnd";
import { render, properties, setProperties, outline, linkTargets, wordCount } from "../markdown";
import { TagsField, CategoryField, DateField, splitTags } from "./shared_fields";
import { openExternal } from "../platform";
import { tagChipClass } from "../views/task_views";

// Pages by last edit, with the archived ones below.
export function Pages(props: { store: Store; nav: Pick<Nav, "page" | "newPage" | "daily"> }) {
  const store = useStore(props.store);
  return (
    <>
      <header>
        <h1>Pages</h1>
        <div class="actions">
          <Button size="sm" variant="outline" onClick={() => props.nav.daily()}>Daily note</Button>
          <Button size="sm" variant="outline" onClick={() => props.nav.newPage()}>New page</Button>
        </div>
      </header>
      <For each={store().pageList} fallback={<div class="empty">No pages yet</div>}>{(p) => (
        <a class="page-row" href={`#/page/${p.id}`} {...draggable({ type: "page", page_id: p.id }, p.title)}>
          <span class="icon">{p.icon || "▭"}</span>
          <span class="title">{p.title}</span>
          <Show when={p.favorite}><span class="star" title="Favorite">★</span></Show>
          <Show when={p.tags?.length}>
            <span class="tags">
              <For each={p.tags.slice(0, 3)}>{(tag) => <span class={tagChipClass(store().tagColors[tag])} data-tag={tag}>{tag}</span>}</For>
            </span>
          </Show>
          <span class="when">{fmtRelative(p.updated_at)}</span>
        </a>
      )}</For>
      <Show when={store().archivedPages.length}>
        <section class="section">
          <h2>Archived <span class="count">{store().archivedPages.length}</span></h2>
          <For each={store().archivedPages}>{(p) => (
            <div class="page-row archived">
              <span class="icon">{p.icon || "▭"}</span>
              <span class="title">{p.title}</span>
              <Button size="sm" variant="ghost" onClick={() => attempt(() => props.store.restorePage(p.id))}>Restore</Button>
            </div>
          )}</For>
        </section>
      </Show>
    </>
  );
}

export function pagesScreen(store: Store, nav: Nav): Screen {
  return mountScreen(() => <Pages store={store} nav={nav} />);
}

type PageNav = Pick<Nav, "page" | "newPage" | "replace" | "go">;

interface PageHandle {
  shortcut(e: KeyboardEvent): boolean;
  flush(): void;
}

// Viewer and editor for one page. Edits save a moment after typing stops,
// like Obsidian; the toggle switches between rendered and source views.
export function PageView(props: { store: Store; nav: PageNav; id: string | null; initialTitle?: string; register?: (handle: PageHandle) => void }) {
  const store = useStore(props.store);
  const known = () => (props.id ? store().pages.get(store().serverId(props.id)) : undefined);
  // Before the first sync the page list is empty, so a deep link waits for
  // the snapshot before it can say the page is gone.
  const ready = () => !props.id || known() != null;
  return (
    <Show when={ready()} fallback={<div class="empty">{store().syncedAt ? "This page was deleted." : "Loading"}</div>}>
      <PageEditor {...props} />
    </Show>
  );
}

function PageEditor(props: { store: Store; nav: PageNav; id: string | null; initialTitle?: string; register?: (handle: PageHandle) => void }) {
  const store = useStore(props.store);
  // A page made on this device keeps its local id in the route; the store
  // maps it to the server's once the create has gone through.
  const [pageId, setPageId] = createSignal(props.id);
  const serverId = () => { const id = pageId(); return id ? store().serverId(id) : null; };
  const page = () => { const id = serverId(); return id ? store().pages.get(id) : undefined; };
  const [mode, setMode] = createSignal<"read" | "edit">(props.id ? "read" : "edit");
  const [title, setTitle] = createSignal(props.initialTitle || page()?.title || "");
  const [body, setBody] = createSignal(page()?.body || "");
  const [state, setState] = createSignal("");
  const [loading, setLoading] = createSignal(!!props.id && page()?.body == null);
  let textarea: HTMLTextAreaElement | undefined;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<void> | null = null;
  let dirty = false;

  onMount(async () => {
    if (loading()) {
      const ok = await attempt(() => props.store.loadPage(props.id!));
      if (ok) { setTitle(page()!.title); setBody(page()!.body || ""); }
      setLoading(false);
    }
    if (props.initialTitle) changed();
  });

  // One request at a time: typing during a save marks the draft dirty and
  // the save runs again when the first one settles, so a new page is never
  // created twice.
  function save() {
    clearTimeout(timer);
    if (saving) { dirty = true; return; }
    const attrs = { title: title().trim() || "Untitled", body: body() };
    setState("Saving");
    saving = attempt(async () => {
      const id = serverId();
      if (id) {
        await props.store.updatePage(id, attrs);
      } else {
        const made = await props.store.createPage(attrs.title, attrs.body);
        setPageId(made.id);
        if (!disposed) props.nav.replace(`page/${made.id}`);
      }
    }).then((ok) => {
      saving = null;
      setState(ok ? "Saved" : "Not saved");
      if (dirty) { dirty = false; save(); }
    });
  }

  function changed() {
    setState("Editing");
    clearTimeout(timer);
    timer = setTimeout(save, 800);
  }

  function flush() {
    if (state() === "Editing") save();
  }

  function edit() {
    setMode("edit");
    queueMicrotask(() => textarea?.focus());
  }

  function openWiki(name: string) {
    const target = props.store.pageByTitle(name);
    if (target) props.nav.page(target.id);
    else props.nav.newPage(name);
  }

  // The copy opens for editing, as on the web.
  async function duplicate() {
    flush();
    await attempt(async () => {
      const copy = await props.store.duplicatePage(serverId()!);
      props.nav.page(copy.id);
    });
  }

  async function archive() {
    flush();
    if (await attempt(() => props.store.archivePage(serverId()!))) props.nav.go("pages");
  }

  // Pages that link to this one by title. The server lists each page's
  // link targets so bodies need not be loaded; a loaded body wins.
  const backlinks = createMemo(() => {
    const wanted = title().trim().toLowerCase();
    if (!wanted) return [] as Page[];
    const targets = (p: Page) => (p.body != null ? linkTargets(p.body) : new Set((p.links || []).map((t) => t.toLowerCase())));
    return ([...store().pages.values()] as Page[])
      .filter((p) => p.id !== serverId() && targets(p).has(wanted))
      .sort((a, b) => a.title.localeCompare(b.title));
  });

  props.register?.({
    flush,
    shortcut(e) {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key === "e") {
        e.preventDefault();
        if (mode() === "edit") setMode("read"); else edit();
        return true;
      }
      if (mod && e.key === "s") {
        e.preventDefault();
        if (state() === "Editing") save(); else note("Saved");
        return true;
      }
      return false;
    }
  });
  onCleanup(() => { disposed = true; flush(); });

  return (
    <Show when={!loading()} fallback={<div class="empty">Loading</div>}>
      <input
        class="title-input"
        type="text"
        value={title()}
        placeholder="Untitled"
        spellcheck={true}
        readOnly={mode() === "read"}
        ref={(el) => { if (!props.id) queueMicrotask(() => el.focus()); }}
        onInput={(e) => { setTitle(e.currentTarget.value); changed(); }}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); edit(); } }}
      />
      <div class="toolbar">
        <span class="save-state">{state()}</span>
        <span class="spacer" />
        <span>{wordCount(body())} words</span>
        <span>{body().length} characters</span>
        <span>{backlinks().length} backlinks</span>
        <Show when={page()?.updated_at}>{(at) => <span>Edited {fmtRelative(at())}</span>}</Show>
        <Show when={serverId() ? page() : undefined}>
          {(p) => (
            <span class="page-actions">
              <button type="button" aria-pressed={!!p().favorite} title={p().favorite ? "Remove from favorites" : "Add to favorites"} onClick={() => attempt(() => props.store.favoritePage(p().id))}>{p().favorite ? "★" : "☆"}</button>
              <button type="button" onClick={duplicate}>Duplicate</button>
              <Show when={p().archived_at} fallback={<button type="button" onClick={archive}>Archive</button>}>
                <button type="button" onClick={() => attempt(() => props.store.restorePage(p().id))}>Restore</button>
              </Show>
            </span>
          )}
        </Show>
        <span class="mode">
          <button aria-pressed={mode() === "read"} onClick={() => setMode("read")}>Read</button>
          <button aria-pressed={mode() === "edit"} onClick={edit}>Edit</button>
        </span>
      </div>
      <Show
        when={mode() === "edit"}
        fallback={
          <Reader store={props.store} body={body()} backlinks={backlinks()} onEdit={edit} openWiki={openWiki} />
        }
      >
        <Editor store={props.store} body={body()} onBody={(next) => { setBody(next); changed(); }} ref={(el) => (textarea = el)} />
      </Show>
    </Show>
  );
}

// The source view: the frontmatter fields above the Markdown. Tags, category
// and date live in the frontmatter, so an edit in either place shows in the
// other.
function Editor(props: { store: Store; body: string; onBody: (body: string) => void; ref: (el: HTMLTextAreaElement) => void }) {
  const initial = properties(props.body);
  const [tags, setTags] = createSignal(splitTags(initial.tags || "").join(", "));
  const [category, setCategory] = createSignal(initial.category || "");
  const [date, setDate] = createSignal(initial.date || "");
  let el: HTMLTextAreaElement | undefined;

  // The textarea grows with the text so the page scrolls, not the box.
  const grow = () => { if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } };
  createEffect(() => { props.body; requestAnimationFrame(grow); });

  function setProps(patch: Record<string, string | string[]>) {
    props.onBody(setProperties(props.body, patch));
  }
  function typed(text: string) {
    const next = properties(text);
    setTags(splitTags(next.tags || "").join(", "));
    setCategory(next.category || "");
    setDate(next.date || "");
    props.onBody(text);
  }
  function keydown(e: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
    if (e.key !== "Tab") return;
    e.preventDefault();
    const { selectionStart, selectionEnd } = e.currentTarget;
    e.currentTarget.setRangeText("  ", selectionStart, selectionEnd, "end");
    props.onBody(e.currentTarget.value);
  }
  return (
    <>
      <div class="props-editor">
        <TagsField store={props.store} prefix="page" value={tags()} onInput={(v) => { setTags(v); setProps({ tags: splitTags(v) }); }} />
        <CategoryField store={props.store} prefix="page" value={category()} onInput={(v) => { setCategory(v); setProps({ category: v.trim() }); }} />
        <DateField prefix="page" value={date()} onInput={(v) => { setDate(v); setProps({ date: v }); }} />
      </div>
      <textarea
        class="body"
        value={props.body}
        placeholder="Write in Markdown. [[Link]] pages, #tag lines, > [!note] callouts."
        spellcheck={true}
        ref={(node) => { el = node; props.ref(node); }}
        onInput={(e) => typed(e.currentTarget.value)}
        onKeyDown={keydown}
      />
    </>
  );
}

function Reader(props: { store: Store; body: string; backlinks: Page[]; onEdit: () => void; openWiki: (title: string) => void }) {
  const store = useStore(props.store);
  const props_ = () => Object.entries(properties(props.body));
  const html = () => render(props.body, { exists: (t: string) => store().pageByTitle(t) != null });
  const heads = () => outline(props.body) as { level: number; text: string }[];
  let prose: HTMLDivElement | undefined;

  function click(e: MouseEvent) {
    const link = (e.target as HTMLElement).closest("a");
    if (!link) return;
    e.preventDefault();
    if (link.dataset.wiki != null) props.openWiki(link.dataset.wiki);
    else if (/^(https?|mailto):/.test(link.getAttribute("href") || "")) openExternal(link.href);
  }
  function jump(index: number) {
    prose?.querySelectorAll("h1,h2,h3")[index]?.scrollIntoView({ block: "start", behavior: "smooth" });
  }
  return (
    <>
      <Show when={props_().length}>
        <dl class="properties"><For each={props_()}>{([k, v]) => <><dt>{k}</dt><dd>{v}</dd></>}</For></dl>
      </Show>
      <Show when={props.body.trim()} fallback={<div class="empty-body" onClick={props.onEdit}>Empty page. Click to write.</div>}>
        <div class="prose" innerHTML={html()} onClick={click} ref={prose} />
      </Show>
      <Show when={heads().length > 1}>
        <nav class="outline">
          <For each={heads()}>{(h, i) => <a href="#" class={`l${h.level}`} onClick={(e) => { e.preventDefault(); jump(i()); }}>{h.text}</a>}</For>
        </nav>
      </Show>
      <Show when={props.backlinks.length}>
        <section class="backlinks">
          <h2>Linked from</h2>
          <For each={props.backlinks}>{(p) => <a href={`#/page/${p.id}`}>{p.title}</a>}</For>
        </section>
      </Show>
    </>
  );
}

export function pageScreen(store: Store, nav: Nav, id: string | null, initialTitle?: string): Screen {
  let handle: PageHandle | undefined;
  const screen = mountScreen(() => <PageView store={store} nav={nav} id={id} initialTitle={initialTitle} register={(h) => (handle = h)} />, "doc");
  return { ...screen, shortcut: (e) => handle?.shortcut(e) ?? false };
}
