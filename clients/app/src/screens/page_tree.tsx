import { createSignal, onCleanup, For, Show } from "solid-js";
import { ChevronRight, Copy, Ellipsis, FilePlus, FileText, Folder, FolderInput, FolderOpen, FolderPlus, LayoutTemplate, PanelTop, Pencil, Smile, Star, Trash2 } from "lucide-solid";
import { setTemplate } from "./templates";
import { useStore } from "../solid";
import { isNote, type Store } from "../store";
import type { Page } from "../types";
import type { Nav } from "./shell";
import { draggable, dropInto, type Payload } from "../dnd";
import { doubleClickOpensTab } from "../click_open";
import { attempt, note, undoNote } from "../notify";
import { editedAt, fmtRelative } from "../format";
import { tagChipClass } from "../views/task_views";
import { pickIcon } from "./icon_picker";
import { EmptyState } from "~/ui/empty-state";
import { confirmArchive } from "./takedown";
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
      if (isNote(node) || node.id === p?.id) continue;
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
  undoNote(`Moved ${page.title || "Untitled"}`, () => store.movePage(id, before), () => store.movePage(id, after));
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

  const top = () => store().pageTree.get("") || [];
  const loose = () => top().filter((p) => p.kind !== "section");
  const sections = () => top().filter((p) => p.kind === "section");
  const children = (id: string) => store().pageTree.get(id) || [];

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
    if (!isNote(p)) return void attempt(() => props.store.updatePage(p.id, { title: next }));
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
        <span class="title">{p.page.title || "Untitled"}</span>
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
    const icon = await pickIcon(p.title, p.icon);
    if (icon != null && icon !== (p.icon || "")) attempt(() => props.store.updatePage(p.id, { icon: icon || null }));
  }

  async function remove(p: Page) {
    const options = await confirmArchive(props.store, p);
    if (!options) return;
    // Archiving a folder or section moves its children up a level; undo moves back the ones still there.
    const children = isNote(p) ? [] : [...props.store.pages.values()].filter((c) => c.parent_id === p.id && !c.archived_at).map((c) => c.id);
    const up = p.parent_id ?? null;
    const restore = async () => {
      await props.store.restorePage(p.id);
      for (const id of children) if ((props.store.pages.get(id)?.parent_id ?? null) === up) props.store.movePage(id, p.id);
    };
    attempt(async () => {
      await props.store.archivePage(p.id, options);
      const text = isNote(p) ? `Archived ${p.title || "Untitled"}` : `Deleted ${p.title || "Untitled"}. Its contents moved up a level.`;
      undoNote(text, restore, () => props.store.archivePage(p.id, options));
    });
  }

  // Folders and sections `p` can move into: not where it is now, and for a
  // folder, never itself or anything inside it.
  const destinations = (p: Page) => (store(), moveDestinations(props.store, p));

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
          <ContextMenuItem onSelect={() => duplicate(p.page)}><Copy size={14} />{p.page.template ? "New note from template" : "Duplicate"}</ContextMenuItem>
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
        <ContextMenuItem danger onSelect={() => remove(p.page)}><Trash2 size={14} />{isNote(p.page) ? "Archive" : "Delete"}</ContextMenuItem>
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
          <span class="when">{fmtRelative(editedAt(p.page))}</span>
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
            <Show when={!children(section.id).length}><EmptyState size="line" title="Drag notes or folders here" /></Show>
          </Show>
        </section>
      )}</For>
      <Show when={!top().length}><EmptyState size="line" title="No notes yet" /></Show>
    </div>
  );
}
