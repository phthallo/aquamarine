import { createSignal, onCleanup, For, Show } from "solid-js";
import { ChevronRight, Copy, Ellipsis, FilePlus, FileText, Folder, FolderInput, FolderOpen, FolderPlus, PanelTop, Pencil, Smile, Star, Trash2 } from "lucide-solid";
import { useStore } from "../solid";
import { isNote, type Store } from "../store";
import type { Page } from "../types";
import type { Nav } from "./shell";
import { draggable, dropTarget, type Payload } from "../dnd";
import { doubleClickOpensTab } from "../click_open";
import { attempt, note, undoNote } from "../notify";
import { fmtRelative } from "../format";
import { tagChipClass } from "../views/task_views";
import { pickIcon } from "./icon_picker";
import { confirmArchive } from "./takedown";
import { canLink, renameLinks } from "../wikilink_rename";
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger
} from "~/ui/context-menu";

const OPEN_KEY = "aquamarine.page-tree.open";

// Renames note `page` and rewrites [[Old title]] in the notes whose links
// went to it. Links by an alias still go to the note and are left alone.
// Returns how many notes linking the old title were not rewritten: locked
// or not loadable, or every one when the new title cannot be linked.
async function renameNote(store: Store, page: Page, title: string) {
  const old = page.title;
  const key = old.trim().toLowerCase();
  const linking = store.linkTarget(old)?.id === page.id
    ? [...store.pages.values()].filter((p) => isNote(p) && store.linksOf(p).includes(key)).map((p) => p.id)
    : [];
  await store.updatePage(page.id, { title });
  if (!canLink(title)) return linking.length;
  let skipped = 0;
  for (const id of linking) {
    let from = store.pages.get(id);
    if (from && from.body == null && !from.locked) from = await store.loadPage(id).catch(() => undefined);
    if (!from || from.locked || from.body == null) {
      skipped++;
      continue;
    }
    const body = renameLinks(from.body, old, title);
    if (body != null) await store.updatePage(id, { body });
  }
  return skipped;
}

type TreeNav = Pick<Nav, "page" | "newPage"> & Partial<Pick<Nav, "openTab">>;

interface TreeProps {
  store: Store;
  nav: TreeNav;
  // The open page, marked in the tree.
  active?: string | null;
  // Tags and edit time on each page row, for the Pages screen.
  detail?: boolean;
  // Hands the header a way to make a top-level folder or section, which
  // opens for renaming in this tree.
  register?: (handle: { create(kind: "folder" | "section"): void }) => void;
}

// Which folders and sections are open survives a reload. Sections start
// open and folders closed.
function loadOpen(): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem(OPEN_KEY) || "{}"); } catch { return {}; }
}

// Moves a page and puts the move on the undo list. The store ignores a move
// that would break the tree, which adds nothing to the list.
function movePage(store: Store, id: string, parentId: string | null) {
  const page = store.pages.get(id);
  const before = page?.parent_id ?? null;
  store.movePage(id, parentId);
  const after = store.pages.get(id)?.parent_id ?? null;
  if (!page || after === before) return;
  undoNote(`Moved ${page.title || "Untitled"}`, () => store.movePage(id, before), () => store.movePage(id, after));
}

// Pages, folders and sections. Loose folders and pages come first, then
// each section with what it holds. Pages and folders drag onto a folder or
// section to move into it, or onto empty tree space to move to the top.
export function PageTree(props: TreeProps) {
  const store = useStore(props.store);
  const [open, setOpen] = createSignal(loadOpen());
  const [renaming, setRenaming] = createSignal<string | null>(null);

  const top = () => store().pageTree.get("") || [];
  const loose = () => top().filter((p) => p.kind !== "section");
  const sections = () => top().filter((p) => p.kind === "section");
  const children = (id: string) => store().pageTree.get(id) || [];

  function isOpen(p: Page) { return open()[p.id] ?? p.kind === "section"; }
  function toggle(p: Page, value = !isOpen(p)) {
    const next = { ...open(), [p.id]: value };
    setOpen(next);
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
  }

  function create(kind: "folder" | "section", parent: Page | null) {
    const made = props.store.createPage(kind === "folder" ? "New folder" : "New section", "", parent?.id ?? null, kind);
    if (parent) toggle(parent, true);
    setRenaming(made.id);
  }
  props.register?.({ create: (kind) => create(kind, null) });

  function newPage(parent: Page) {
    toggle(parent, true);
    props.nav.newPage(undefined, parent.id);
  }

  // A locked page's title and body are sealed together, and a new title
  // can't be sealed without the body, which this device can't read.
  function startRename(p: Page) {
    if (!p.locked) setRenaming(p.id);
  }

  function rename(p: Page, title: string) {
    // Removing the input fires blur, which calls this a second time.
    if (renaming() !== p.id) return;
    setRenaming(null);
    const next = title.trim();
    if (!next || next === p.title) return;
    if (!isNote(p)) return void attempt(() => props.store.updatePage(p.id, { title: next }));
    attempt(async () => {
      const skipped = await renameNote(props.store, p, next);
      if (skipped) note(`${skipped} ${skipped === 1 ? "note still links" : "notes still link"} to [[${p.title}]]: ${canLink(next) ? "they're locked or couldn't be loaded" : "the new title has ], | or #, which can't be in a link"}.`);
    });
  }

  // A drop target that moves the dragged page or folder into `parent`.
  function target(el: Element, parent: () => Page | null) {
    const movable = (payload: Payload): payload is Extract<Payload, { page_id: string }> =>
      (payload.type === "page" || payload.type === "folder") && payload.page_id !== parent()?.id;
    const off = dropTarget(el, {
      accepts: (payload) => movable(payload) && (payload.type === "page" || !within(parent(), payload.page_id)),
      over: () => el.classList.add("drop-into"),
      leave: () => el.classList.remove("drop-into"),
      drop: (payload) => {
        if (!movable(payload)) return;
        const into = parent();
        movePage(props.store, props.store.serverId(payload.page_id), into?.id ?? null);
        if (into) toggle(into, true);
      }
    });
    onCleanup(off);
  }

  // Whether `node` is the page `id` or inside it.
  function within(node: Page | null, id: string) {
    for (let p: Page | null | undefined = node; p; p = p.parent_id ? props.store.pages.get(p.parent_id) : null) if (p.id === id) return true;
    return false;
  }

  function Title(p: { page: Page }) {
    return (
      <Show when={renaming() === p.page.id} fallback={<span class="title">{p.page.title || "Untitled"}</span>}>
        <input
          class="rename"
          value={p.page.title}
          ref={(el) => queueMicrotask(() => { el.focus(); el.select(); })}
          onClick={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (e.key === "Enter") rename(p.page, e.currentTarget.value);
            if (e.key === "Escape") setRenaming(null);
          }}
          onBlur={(e) => rename(p.page, e.currentTarget.value)}
        />
      </Show>
    );
  }

  async function changeIcon(p: Page) {
    const icon = await pickIcon(p.title, p.icon);
    if (icon != null && icon !== (p.icon || "")) attempt(() => props.store.updatePage(p.id, { icon: icon || null }));
  }

  async function remove(p: Page) {
    const options = await confirmArchive(props.store, p);
    if (!options) return;
    attempt(async () => {
      await props.store.archivePage(p.id, options);
      if (isNote(p)) undoNote(`Archived ${p.title || "Untitled"}`, () => props.store.restorePage(p.id), () => props.store.archivePage(p.id, options));
      else note(`Deleted ${p.title}. Its contents moved up a level.`);
    });
  }

  // Folders and sections `p` can move into: not where it is now, and for a
  // folder, never itself or anything inside it.
  function destinations(p: Page) {
    const out: { id: string | null; label: string }[] = [];
    if (p.parent_id) out.push({ id: null, label: "Top level" });
    const walk = (list: Page[], trail: string[]) => {
      for (const node of list) {
        if (isNote(node) || node.id === p.id) continue;
        const path = [...trail, node.title || "Untitled"];
        if (node.id !== p.parent_id) out.push({ id: node.id, label: path.join(" / ") });
        walk(children(node.id), path);
      }
    };
    walk(p.kind === "section" ? [] : top(), []);
    return out;
  }

  // Opens the row's context menu under the ⋯ button.
  function openMenu(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const button = e.currentTarget as HTMLElement;
    const rect = button.getBoundingClientRect();
    button.closest("[data-menu-trigger]")?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: rect.left, clientY: rect.bottom }));
  }

  function MenuButton(p: { page: Page }) {
    return (
      <button type="button" class="tree-menu" aria-label={`${p.page.title || "Untitled"} actions`} onClick={openMenu} onPointerDown={(e) => e.stopPropagation()}>
        <Ellipsis size={14} />
      </button>
    );
  }

  // The server makes the copy at the top level; it goes beside the original.
  function duplicate(p: Page) {
    attempt(async () => {
      const copy = await props.store.duplicatePage(p.id);
      if (p.parent_id) props.store.movePage(copy.id, p.parent_id);
      props.nav.page(copy.id);
    });
  }

  function Menu(p: { page: Page }) {
    const noteRow = () => isNote(p.page);
    return (
      <ContextMenuContent>
        <Show when={noteRow()} fallback={
          <>
            <ContextMenuItem onSelect={() => newPage(p.page)}><FilePlus size={14} />New page</ContextMenuItem>
            <ContextMenuItem onSelect={() => create("folder", p.page)}><FolderPlus size={14} />New folder</ContextMenuItem>
          </>
        }>
          <ContextMenuItem onSelect={() => props.nav.page(p.page.id)}><FileText size={14} />Open</ContextMenuItem>
          <Show when={props.nav.openTab}>
            <ContextMenuItem onSelect={() => props.nav.openTab!(`page/${p.page.id}`)}><PanelTop size={14} />Open in new tab</ContextMenuItem>
          </Show>
        </Show>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={p.page.locked} onSelect={() => startRename(p.page)}>
          <Pencil size={14} />Rename
          <Show when={p.page.locked} fallback={<kbd class="ml-auto text-xs opacity-60">F2</kbd>}>
            <span class="ml-auto text-xs opacity-60">No key on this device</span>
          </Show>
        </ContextMenuItem>
        <Show when={p.page.kind !== "section"}>
          <ContextMenuItem onSelect={() => changeIcon(p.page)}><Smile size={14} />{p.page.icon ? "Change icon" : "Add icon"}</ContextMenuItem>
        </Show>
        <Show when={noteRow()}>
          <ContextMenuItem onSelect={() => attempt(() => props.store.favoritePage(p.page.id))}>
            <Star size={14} />{p.page.favorite ? "Remove from favorites" : "Add to favorites"}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => duplicate(p.page)}><Copy size={14} />Duplicate</ContextMenuItem>
        </Show>
        <Show when={destinations(p.page).length}>
          <ContextMenuSub overlap gutter={4}>
            <ContextMenuSubTrigger><FolderInput size={14} />Move to</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <For each={destinations(p.page)}>{(d) => (
                <ContextMenuItem onSelect={() => { movePage(props.store, p.page.id, d.id); const into = d.id && props.store.pages.get(d.id); if (into) toggle(into, true); }}>{d.label}</ContextMenuItem>
              )}</For>
            </ContextMenuSubContent>
          </ContextMenuSub>
        </Show>
        <ContextMenuSeparator />
        <ContextMenuItem class="danger" onSelect={() => remove(p.page)}><Trash2 size={14} />{isNote(p.page) ? "Archive" : "Delete"}</ContextMenuItem>
      </ContextMenuContent>
    );
  }

  function NoteRow(p: { page: Page; depth: number }) {
    return (
      <ContextMenu>
        <ContextMenuTrigger
          as="a"
          data-menu-trigger
          class="tree-row note"
          style={{ "--depth": p.depth }}
          href={`#/page/${p.page.id}`}
          aria-current={props.active === p.page.id ? "page" : undefined}
          onDblClick={(e: MouseEvent) => { e.preventDefault(); if (!doubleClickOpensTab(props.store.preferences)) startRename(p.page); }}
          onKeyDown={(e: KeyboardEvent) => { if (e.key === "F2" && e.target === e.currentTarget) { e.preventDefault(); startRename(p.page); } }}
          {...draggable({ type: "page", page_id: p.page.id }, p.page.title)}
        >
        <span class="glyph">{p.page.icon || <FileText size={14} />}</span>
        <Title page={p.page} />
        <Show when={props.detail}>
          <Show when={p.page.favorite}><span class="star" title="Favorite">★</span></Show>
          <Show when={p.page.tags?.length}>
            <span class="tags">
              <For each={p.page.tags.slice(0, 3)}>{(tag) => <span class={tagChipClass(store().tagColors[tag])} data-tag-menu={tag}>{tag}</span>}</For>
            </span>
          </Show>
          <span class="when">{fmtRelative(p.page.updated_at)}</span>
        </Show>
        <MenuButton page={p.page} />
        </ContextMenuTrigger>
        <Menu page={p.page} />
      </ContextMenu>
    );
  }

  function FolderNode(p: { page: Page; depth: number }) {
    return (
      <div class="tree-folder">
        <ContextMenu>
        <ContextMenuTrigger
          as="div"
          data-menu-trigger
          class="tree-row folder"
          style={{ "--depth": p.depth }}
          role="button"
          tabIndex={0}
          aria-expanded={isOpen(p.page)}
          ref={(el) => target(el, () => p.page)}
          onClick={() => renaming() !== p.page.id && toggle(p.page)}
          onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter") toggle(p.page); else if (e.key === "F2") { e.preventDefault(); startRename(p.page); } }}
          onDblClick={() => startRename(p.page)}
          {...draggable({ type: "folder", page_id: p.page.id }, p.page.title)}
        >
          <ChevronRight size={12} class="chevron" />
          <span class="glyph">{p.page.icon || (isOpen(p.page) ? <FolderOpen size={14} /> : <Folder size={14} />)}</span>
          <Title page={p.page} />
          <Show when={!isOpen(p.page) && children(p.page.id).length}>
            <span class="count">{children(p.page.id).length}</span>
          </Show>
          <MenuButton page={p.page} />
        </ContextMenuTrigger>
        <Menu page={p.page} />
        </ContextMenu>
        <Show when={isOpen(p.page)}>
          <Nodes list={children(p.page.id)} depth={p.depth + 1} />
        </Show>
      </div>
    );
  }

  function Nodes(p: { list: Page[]; depth: number }) {
    return (
      <For each={p.list}>{(page) => (
        <Show when={isNote(page)} fallback={<FolderNode page={page} depth={p.depth} />}>
          <NoteRow page={page} depth={p.depth} />
          <Nodes list={children(page.id)} depth={p.depth + 1} />
        </Show>
      )}</For>
    );
  }

  return (
    <div class="page-tree" classList={{ detail: !!props.detail }} ref={(el) => target(el, () => null)}>
      <Nodes list={loose()} depth={0} />
      <For each={sections()}>{(section) => (
        <section class="tree-section">
          <ContextMenu>
          <ContextMenuTrigger
            as="div"
            data-menu-trigger
            class="tree-section-head"
            role="button"
            tabIndex={0}
            aria-expanded={isOpen(section)}
            ref={(el) => target(el, () => section)}
            onClick={() => renaming() !== section.id && toggle(section)}
            onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter") toggle(section); else if (e.key === "F2") { e.preventDefault(); startRename(section); } }}
            onDblClick={() => startRename(section)}
          >
            <ChevronRight size={12} class="chevron" />
            <Title page={section} />
            <MenuButton page={section} />
          </ContextMenuTrigger>
          <Menu page={section} />
          </ContextMenu>
          <Show when={isOpen(section)}>
            <Nodes list={children(section.id)} depth={0} />
            <Show when={!children(section.id).length}><div class="empty">Drag pages or folders here</div></Show>
          </Show>
        </section>
      )}</For>
      <Show when={!top().length}><div class="empty">No pages yet</div></Show>
    </div>
  );
}
