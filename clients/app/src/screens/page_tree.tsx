import { createMemo, createSignal, onCleanup, For, Show } from "solid-js";
import { ChevronRight, Copy, Ellipsis, FilePlus, FileText, Folder, FolderInput, FolderOpen, FolderPlus, LayoutDashboard, LayoutTemplate, PanelTop, Pencil, Smile, Star, Trash2 } from "lucide-solid";
import { setTemplate } from "./templates";
import { useStore } from "../solid";
import type { Store } from "../store";
import { isNote, isNoteOrCanvas } from "../page_kind";
import type { Page } from "../types";
import type { Nav } from "./shell";
import { draggable, dropInto, type Payload } from "../dnd";
import { doubleClickOpensTab } from "../click_open";
import { nextTask } from "../next_task";
import { attempt, note, undoNote } from "../notify";
import { editedAt, fmtRelative, noteTitle } from "../format";
import { tagChipClass } from "../views/task_views";
import { pickIcon } from "./icon_picker";
import { EmptyState } from "~/ui/empty-state";
import { archivePage, duplicatePage } from "./page_actions";
import { renameNote, skippedLinksNote } from "../note_rename";
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger
} from "~/ui/context-menu";

const OPEN_KEY = "aquamarine.page-tree.open";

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

// Folders and sections `p` can move into: not where it is now, and for a
// folder, never itself or anything inside it. With `p` null, every folder
// and the top level, for a page not made yet.
export function moveDestinations(store: Store, p: Pick<Page, "id" | "kind" | "parent_id"> | null) {
  const out: { id: string | null; label: string }[] = [];
  if (!p || p.parent_id) out.push({ id: null, label: "Top level" });
  const walk = (list: Page[], trail: string[]) => {
    for (const node of list) {
      if (isNoteOrCanvas(node) || node.id === p?.id) continue;
      const path = [...trail, node.title || "Untitled"];
      if (node.id !== p?.parent_id) out.push({ id: node.id, label: path.join(" / ") });
      walk(store.pageTree.get(node.id) || [], path);
    }
  };
  walk(p?.kind === "section" ? [] : store.pageTree.get("") || [], []);
  return out;
}

// Moves a page and puts the move on the undo list. The store ignores a move
// that would break the tree, which adds nothing to the list.
export function movePage(store: Store, id: string, parentId: string | null) {
  const page = store.pages.get(id);
  const before = page?.parent_id ?? null;
  store.movePage(id, parentId);
  const after = store.pages.get(id)?.parent_id ?? null;
  if (!page || after === before) return;
  undoNote(`Moved ${noteTitle(page)}`, () => store.movePage(id, before), () => store.movePage(id, after));
}

// Pages, folders and sections. Loose folders and pages come first, then
// each section with what it holds. Pages and folders drag onto a folder or
// section to move into it, or onto empty tree space to move to the top.
export function PageTree(props: TreeProps) {
  const store = useStore(props.store);
  const [open, setOpen] = createSignal(loadOpen());
  const [renamingId, setRenamingId] = createSignal<string | null>(null);
  // A new folder's or section's row is replaced when its create is answered and it takes
  // the server's id; the field opens again on that row with what was typed.
  const renaming = () => { const id = renamingId(); return id && props.store.serverId(id); };
  const [draft, setDraft] = createSignal("");
  const setRenaming = (page: Page | null) => {
    setDraft(page?.title ?? "");
    setRenamingId(page?.id ?? null);
  };

  // Store.pageTree builds the whole tree on each read; read it once per change,
  // not once per row.
  const tree = createMemo(() => store().pageTree);
  const top = () => tree().get("") || [];
  const loose = () => top().filter((p) => p.kind !== "section");
  const sections = () => top().filter((p) => p.kind === "section");
  const children = (id: string) => tree().get(id) || [];

  function isOpen(p: Page) { return open()[p.id] ?? p.kind === "section"; }
  function toggle(p: Page, value = !isOpen(p)) {
    setOpen({ ...open(), [p.id]: value });
    // The sidebar and the Notes screen each show a tree; neither may write
    // back the other's folders as they were when it mounted.
    try { localStorage.setItem(OPEN_KEY, JSON.stringify({ ...loadOpen(), [p.id]: value })); } catch { /* storage unavailable */ }
  }

  function create(kind: "folder" | "section", parent: Page | null) {
    const made = props.store.createPage(kind === "folder" ? "New folder" : "New section", "", parent?.id ?? null, kind);
    if (parent) toggle(parent, true);
    setRenaming(made);
  }
  props.register?.({ create: (kind) => create(kind, null) });

  function newPage(parent: Page) {
    toggle(parent, true);
    props.nav.newPage(undefined, parent.id);
  }

  // A locked page's title and body are sealed together, and a new title
  // can't be sealed without the body, which this device can't read.
  function startRename(p: Page) {
    if (!p.locked) setRenaming(p);
  }

  function rename(p: Page, title: string) {
    // Removing the input fires blur, which calls this a second time.
    if (renaming() !== props.store.serverId(p.id)) return;
    setRenaming(null);
    const next = title.trim();
    if (!next || next === p.title) return;
    if (!isNote(p) && p.kind !== "canvas") return void attempt(() => props.store.updatePage(p.id, { title: next }));
    const old = p.title;
    attempt(async () => {
      const skipped = await renameNote(props.store, p, next);
      if (skipped) note(skippedLinksNote(skipped, old, next));
    });
  }

  // A drop target that moves the dragged page or folder into `parent`.
  function target(el: Element, parent: () => Page | null) {
    const movable = (payload: Payload): payload is Extract<Payload, { page_id: string }> =>
      (payload.type === "page" || payload.type === "folder") && payload.page_id !== parent()?.id;
    const off = dropInto(el, {
      accepts: (payload) => movable(payload) && (payload.type === "page" || !within(parent(), payload.page_id)),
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
      <Show when={renaming() === p.page.id} fallback={<>
        <span class="title">{noteTitle(p.page)}</span>
        <Show when={p.page.template}><span class="tree-note">template</span></Show>
        <Show when={store().draftError(p.page.id)}>{(reason) => <span class="draft-error" title={reason()}>Not saved</span>}</Show>
      </>}>
        <input
          class="rename"
          maxlength={200}
          value={draft()}
          ref={(el) => queueMicrotask(() => {
            el.focus();
            // Reopened after the id changed: the caret goes back after what was typed.
            if (draft() === p.page.title) el.select();
            else el.setSelectionRange(el.value.length, el.value.length);
          })}
          onClick={(e) => e.preventDefault()}
          onInput={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") rename(p.page, e.currentTarget.value);
            if (e.key === "Escape") setRenaming(null);
          }}
          onBlur={(e) => {
            // This row's page took the server's id: the field is being
            // removed, and the new row's field takes over.
            if (props.store.serverId(p.page.id) !== p.page.id) return;
            rename(p.page, e.currentTarget.value);
          }}
        />
      </Show>
    );
  }

  async function changeIcon(p: Page) {
    const icon = await pickIcon(noteTitle(p), p.icon);
    if (icon != null && icon !== (p.icon || "")) attempt(() => props.store.updatePage(p.id, { icon: icon || null }));
  }

  // Folders and sections `p` can move into: not where it is now, and for a
  // folder, never itself or anything inside it.
  const destinations = (p: Page) => (store(), moveDestinations(props.store, p));

  // One context menu serves every row; a menu root per row made the first
  // render of a large tree several times slower. `menuRow` is the row it
  // opens for, set by the event that opens it. With no row under the event
  // the menu stays disabled and the browser's own menu shows.
  const [menuRow, setMenuRow] = createSignal<{ page: Page; el: HTMLElement } | null>(null);
  const [menuOpen, setMenuOpen] = createSignal(false);
  function rowOf(e: Event) {
    const el = (e.target as Element | null)?.closest?.<HTMLElement>("[data-menu-trigger]");
    const id = el?.dataset.pageId;
    const page = id ? props.store.pages.get(id) ?? props.store.pages.get(props.store.serverId(id)) : undefined;
    return el && page ? { page, el } : null;
  }
  function aim(e: Event) {
    if (!menuOpen()) setMenuRow(rowOf(e));
  }
  function menuOpenChange(open: boolean) {
    setMenuOpen(open);
    const el = menuRow()?.el;
    if (!el) return;
    el.toggleAttribute("data-expanded", open);
    // Kobalte gives focus back to the trigger, which is the whole tree. Focus
    // that a picked item moved on (a rename field, a dialog) stays where it is.
    if (!open) nextTask(() => {
      const at = document.activeElement;
      const lost = !at || at === document.body || at === el.closest(".page-tree") || at.closest("[role=menu]");
      if (el.isConnected && lost) el.focus();
    });
  }

  // Opens `row`'s menu below `anchor`, as a right-click there would.
  function openAt(row: Element, anchor: Element) {
    const rect = anchor.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: rect.left, clientY: rect.bottom }));
  }

  // Opens the row's context menu under the ⋯ button.
  function openMenu(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const button = e.currentTarget as HTMLElement;
    const row = button.closest("[data-menu-trigger]");
    if (row) openAt(row, button);
  }

  // Shift+F10 and the ContextMenu key open the focused row's menu.
  function menuKey(e: KeyboardEvent) {
    if (e.key !== "ContextMenu" && !(e.key === "F10" && e.shiftKey)) return;
    const row = rowOf(e);
    if (!row || e.target !== row.el) return;
    e.preventDefault();
    openAt(row.el, row.el);
  }

  function MenuButton(p: { page: Page }) {
    return (
      <button type="button" class="tree-menu" aria-label={`${noteTitle(p.page)} actions`} onClick={openMenu} onPointerDown={(e) => e.stopPropagation()}>
        <Ellipsis size={14} />
      </button>
    );
  }

  function Menu(p: { page: Page }) {
    const noteRow = () => isNoteOrCanvas(p.page);
    return (
      <ContextMenuContent onCloseAutoFocus={(e: Event) => { const el = menuRow()?.el; if (el?.isConnected) { e.preventDefault(); el.focus(); } }}>
        <Show when={noteRow()} fallback={
          <>
            <ContextMenuItem onSelect={() => newPage(p.page)}><FilePlus size={14} />New note</ContextMenuItem>
            <ContextMenuItem onSelect={() => create("folder", p.page)}><FolderPlus size={14} />New folder</ContextMenuItem>
          </>
        }>
          <ContextMenuItem onSelect={() => props.nav.page(p.page.id)}><FileText size={14} />Open</ContextMenuItem>
          <Show when={props.nav.openTab}>
            <ContextMenuItem onSelect={() => props.nav.openTab!(`page/${p.page.id}`)}><PanelTop size={14} />Open in new tab</ContextMenuItem>
          </Show>
        </Show>
        <ContextMenuSeparator />
        <ContextMenuItem {...(p.page.locked !== undefined && { disabled: p.page.locked })} onSelect={() => startRename(p.page)}>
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
          <ContextMenuItem onSelect={() => duplicatePage(props.store, p.page, props.nav.page)}><Copy size={14} />{p.page.template ? "New note from template" : "Duplicate"}</ContextMenuItem>
          <ContextMenuItem onSelect={() => setTemplate(props.store, p.page.id, !p.page.template)}>
            <LayoutTemplate size={14} />{p.page.template ? "Stop using as template" : "Use as template"}
          </ContextMenuItem>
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
        <ContextMenuItem danger onSelect={() => archivePage(props.store, p.page)}><Trash2 size={14} />{isNoteOrCanvas(p.page) ? "Archive" : "Delete"}</ContextMenuItem>
      </ContextMenuContent>
    );
  }

  function NoteRow(p: { page: Page; depth: number }) {
    return (
      <a
        data-menu-trigger
        data-page-id={p.page.id}
        class="tree-row note"
        style={{ "--depth": p.depth }}
        href={`#/page/${p.page.id}`}
        aria-current={props.active === p.page.id ? "page" : undefined}
        onDblClick={(e: MouseEvent) => { e.preventDefault(); if (!doubleClickOpensTab(props.store.preferences)) startRename(p.page); }}
        onKeyDown={(e: KeyboardEvent) => { if (e.key === "F2" && e.target === e.currentTarget) { e.preventDefault(); startRename(p.page); } }}
        {...draggable({ type: "page", page_id: p.page.id }, noteTitle(p.page))}
      >
        <span class="glyph">{p.page.icon || (p.page.kind === "canvas" ? <LayoutDashboard size={14} /> : <FileText size={14} />)}</span>
        <Title page={p.page} />
        <Show when={props.detail}>
          <Show when={p.page.favorite}><span class="star" title="Favorite">★</span></Show>
          <Show when={p.page.tags?.length}>
            <span class="tags">
              <For each={p.page.tags.slice(0, 3)}>{(tag) => <span class={tagChipClass(store().tagColors[tag])} data-tag-menu={tag}>{tag}</span>}</For>
            </span>
          </Show>
          <span class="when">{fmtRelative(editedAt(p.page), "short")}</span>
        </Show>
        <MenuButton page={p.page} />
      </a>
    );
  }

  function FolderNode(p: { page: Page; depth: number }) {
    return (
      <div class="tree-folder">
        <div
          data-menu-trigger
          data-page-id={p.page.id}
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
        </div>
        <Show when={isOpen(p.page)}>
          <Nodes list={children(p.page.id)} depth={p.depth + 1} />
        </Show>
      </div>
    );
  }

  function Nodes(p: { list: Page[]; depth: number }) {
    return (
      <For each={p.list}>{(page) => (
        <Show when={isNoteOrCanvas(page)} fallback={<FolderNode page={page} depth={p.depth} />}>
          <NoteRow page={page} depth={p.depth} />
          <Nodes list={children(page.id)} depth={p.depth + 1} />
        </Show>
      )}</For>
    );
  }

  return (
    <ContextMenu onOpenChange={menuOpenChange}>
    <ContextMenuTrigger
      as="div"
      class="page-tree"
      classList={{ detail: !!props.detail }}
      ref={(el: HTMLElement) => target(el, () => null)}
      disabled={!menuRow()}
      onContextMenu={aim}
      onPointerDown={aim}
      onKeyDown={menuKey}
    >
      <Nodes list={loose()} depth={0} />
      <For each={sections()}>{(section) => (
        <section class="tree-section">
          <div
            data-menu-trigger
            data-page-id={section.id}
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
          </div>
          <Show when={isOpen(section)}>
            <Nodes list={children(section.id)} depth={0} />
            <Show when={!children(section.id).length}><EmptyState size="line" title="Drag notes or folders here" /></Show>
          </Show>
        </section>
      )}</For>
      <Show when={!top().length}><EmptyState size="line" title="No notes yet" /></Show>
    </ContextMenuTrigger>
    <Show when={menuRow()?.page} keyed>{(page) => <Menu page={page} />}</Show>
    </ContextMenu>
  );
}
