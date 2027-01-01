import { createMemo, createSignal, onCleanup, onMount, For, Show, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { Archive, CheckSquare, ChevronRight, Copy, Ellipsis, FilePlus, FileText, Folder, FolderInput, FolderOpen, FolderPlus, LayoutDashboard, LayoutTemplate, PanelTop, Pencil, Smile, Star, Trash2 } from "lucide-solid";
import { setTemplate } from "./templates";
import { useStore } from "../solid";
import type { Store } from "../store";
import { isNote, isNoteOrCanvas } from "../page_kind";
import type { Page } from "../types";
import type { Nav } from "./shell";
import { draggable, dropInto, type Payload } from "../dnd";
import { doubleClickOpensTab } from "../click_open";
import { nextTask } from "../next_task";
import { appShortcut, listShortcut } from "../shortcuts";
import { pickFirst } from "~/ui/menu-styles";
import { attempt, notice, undoNote } from "../notify";
import { editedAt, fmtRelative, MONTHS_LONG, noteTitle } from "../format";
import { groupDailyNotes } from "../daily_groups";
import { DAILY_FOLDER } from "../store/shared";
import { leavingSaved } from "../saved_folder";
import { dayOf } from "../zone";
import { tagChipClass } from "../views/task_day";
import { pickIcon } from "./icon_picker";
import { EmptyState } from "~/ui/empty-state";
import { archivePage, duplicatePage } from "./page_actions";
import { listedBody, watchItem } from "../web_watches";
import { renameNote, skippedLinksNote } from "../note_rename";
import { SEPARATOR, isGroup, type Action, type MenuEntry } from "../actions/action";
import { createListSelection, SelectionSlot } from "../views/selection";
import { savedRecord } from "../lib/saved_record";
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger
} from "~/ui/context-menu";

const OPEN_KEY = "aquamarine.page-tree.open";
// Starts the key a year or month of daily notes is saved under in OPEN_KEY,
// beside page ids.
const DAILY_GROUP = "daily:";
const ROWS = "[data-menu-trigger], [data-tree-group]";

const isDailyFolder = (p: Page) => p.kind === "folder" && p.title === DAILY_FOLDER && !p.parent_id && !p.template;

type TreeNav = Pick<Nav, "page" | "newPage"> & Partial<Pick<Nav, "openTab">>;

export interface TreeHandle {
  create(kind: "folder" | "section", parentId?: string | null): void;
  reveal(folderId: string): void;
  expand(folderId: string): void;
  current(): string | null | undefined;
}

interface TreeProps {
  store: Store;
  nav: TreeNav;
  // The open page, marked in the tree.
  active?: string | null;
  // Tags and edit time on each page row, for the Pages screen.
  detail?: boolean;
  // Hands the header a way to make a top-level folder or section, which
  // opens for renaming in this tree.
  register?: (handle: TreeHandle) => void;
  // Starred notes listed above the tree, as the sidebar shows them.
  favorites?: boolean;
  // A labelled New note sits above the tree, so an empty tree points at it.
  pointAtNewNote?: boolean;
}

// Notes with changes from agents, workflows or MCP clients the member has not
// looked at yet, by server id, with the latest writer's kind, for the dot by
// their titles. Fetched while the tree shows; note_marks.tsx clears a note's entry.
export const [unseen, setUnseen] = createSignal<ReadonlyMap<string, string>>(new Map());

// Which folders and sections are open survives a reload. Sections start
// open and folders closed.
const loadOpen = () => savedRecord<boolean>(OPEN_KEY);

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
  if (!page) return;
  const left = leavingSaved(store, [page], parentId);
  const before = page.parent_id ?? null;
  store.movePage(id, parentId);
  const after = store.pages.get(id)?.parent_id ?? null;
  if (after === before) return;
  undoNote(`Moved ${noteTitle(page)}${left}`, () => store.movePage(id, before), () => store.movePage(id, after));
}

// Pages, folders and sections. Loose folders and pages come first, then
// each section with what it holds. Pages and folders drag onto a folder or
// section to move into it, or onto empty tree space to move to the top.
// Notes and folders can be selected several at a time (views/selection.tsx).
export function PageTree(props: TreeProps) {
  const store = useStore(props.store);
  const selection = createListSelection({ skip: ".tree-section-head" });
  onMount(() => {
    const watched = props.store;
    let askedAt = -Infinity;
    let later: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      clearTimeout(later);
      later = undefined;
      if (document.visibilityState === "hidden") return;
      askedAt = Date.now();
      watched.api.get<{ pages: { id: string; writer_kind: string }[] }>("/records/unseen").then((r) => setUnseen(new Map(r.pages.map((p) => [p.id, p.writer_kind]))), () => {});
    };
    // At once, or a minute after the last time it asked.
    const noteChanged = () => { later ??= setTimeout(ask, Math.max(0, askedAt + 60_000 - Date.now())); };
    ask();
    watched.noteWatch.add(noteChanged);
    // Changes seen on another device don't come in the change feed.
    const timer = setInterval(ask, 600_000);
    document.addEventListener("visibilitychange", ask);
    onCleanup(() => { clearTimeout(later); clearInterval(timer); watched.noteWatch.delete(noteChanged); document.removeEventListener("visibilitychange", ask); });
  });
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
  // not once per row. A change that leaves the tree's pages and order as they
  // were, such as one to a task, keeps the old tree, so no row is drawn again.
  const tree = createMemo(() => store().pageTree, undefined, { equals: sameTree });
  // Why each draft note was refused, and the tag colours, read once per change.
  const refusals = createMemo(() => {
    const s = store();
    return new Map(s.notSaved.filter((n) => n.kind === "page").map((n) => [n.id, s.draftError(n.id)]));
  }, undefined, { equals: (a, b) => a.size === b.size && [...a].every(([id, why]) => b.get(id) === why) });
  const tagColors = createMemo(() => store().tagColors);
  const top = () => tree().get("") || [];
  const loose = () => top().filter((p) => p.kind !== "section");
  const sections = () => top().filter((p) => p.kind === "section");
  const children = (id: string) => tree().get(id) || [];

  // `id`: a page's, or a daily note group's (`DAILY_GROUP`).
  function saveOpen(id: string, value: boolean) {
    setOpen({ ...open(), [id]: value });
    // The sidebar and the Notes screen each show a tree; neither may write
    // back the other's folders as they were when it mounted.
    try { localStorage.setItem(OPEN_KEY, JSON.stringify({ ...loadOpen(), [id]: value })); } catch { /* storage unavailable */ }
  }
  function isOpen(p: Page) { return open()[p.id] ?? p.kind === "section"; }
  function toggle(p: Page, value = !isOpen(p)) { saveOpen(p.id, value); }
  const today = createMemo(() => store().today?.date || dayOf(new Date(), store().timezone));

  function create(kind: "folder" | "section", parent: Page | null) {
    const made = props.store.createPage(kind === "folder" ? "New folder" : "New section", "", parent?.id ?? null, kind);
    if (parent) expand(parent.id);
    setRenamingStarred(false);
    setRenaming(made);
  }
  // Opens `id` and the folders down to it.
  function expand(id: string) {
    const opened: Record<string, boolean> = {};
    for (let p = props.store.pages.get(id); p && Object.keys(opened).length < 50; p = p.parent_id ? props.store.pages.get(p.parent_id) : undefined) opened[p.id] = true;
    setOpen({ ...open(), ...opened });
    try { localStorage.setItem(OPEN_KEY, JSON.stringify({ ...loadOpen(), ...opened })); } catch { /* storage unavailable */ }
  }
  // Opens the folders down to `id` and moves focus to its row.
  function reveal(id: string) {
    expand(id);
    requestAnimationFrame(() => {
      const row = treeEl?.querySelector<HTMLElement>(`.tree-row.folder[data-page-id="${CSS.escape(id)}"]`);
      row?.scrollIntoView?.({ block: "nearest" });
      row?.focus({ preventScroll: true });
    });
  }

  // The row last focused in this tree, kept while focus is on the note
  // actions above it, a menu they open or the command palette, so New note
  // and New folder there know where the member is.
  let placeRow: string | null = null;
  const trackFocus = (e: FocusEvent) => {
    const el = e.target instanceof Element ? e.target : null;
    if (el && treeEl?.contains(el)) {
      const row = el.closest<HTMLElement>(ROWS);
      placeRow = row?.dataset.pageId ?? row?.dataset.folderId ?? null;
    } else if (!el?.closest(".note-actions, .tree-head, .notes-head, [role=menu], [role=dialog], .head-search")) placeRow = null;
  };
  document.addEventListener("focusin", trackFocus);
  onCleanup(() => document.removeEventListener("focusin", trackFocus));
  // The folder a new note or folder goes in: the focused folder or section,
  // or the folder of the focused note; undefined when no row was focused.
  function current(): string | null | undefined {
    const page = placeRow ? props.store.pages.get(placeRow) : undefined;
    if (!page) return undefined;
    return isNoteOrCanvas(page) ? page.parent_id ?? null : page.id;
  }
  props.register?.({ create: (kind, parentId = null) => create(kind, parentId ? props.store.pages.get(parentId) ?? null : null), reveal, expand, current });

  function newPage(parent: Page) {
    toggle(parent, true);
    props.nav.newPage(undefined, parent.id);
  }

  // A locked page's title and body are sealed together, and a new title
  // can't be sealed without the body, which this device can't read.
  // A starred note is listed twice; its name field opens in the row it was asked on.
  const [renamingStarred, setRenamingStarred] = createSignal(false);
  function startRename(p: Page, starred = false) {
    if (p.locked) return;
    setRenamingStarred(starred);
    setRenaming(p);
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
      if (skipped) notice({ text: skippedLinksNote(skipped, old, next) });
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
      },
      rest: () => { const into = parent(); if (into && !isOpen(into)) toggle(into, true); }
    });
    onCleanup(off);
  }

  // Whether `node` is the page `id` or inside it.
  function within(node: Page | null, id: string) {
    for (let p: Page | null | undefined = node; p; p = p.parent_id ? props.store.pages.get(p.parent_id) : null) if (p.id === id) return true;
    return false;
  }

  function Title(p: { page: Page; starred?: boolean }) {
    return (
      <Show when={renaming() === p.page.id && renamingStarred() === !!p.starred} fallback={<>
        <span class="title">{noteTitle(p.page)}</span>
        <Show when={unseen().get(props.store.serverId(p.page.id))}>{(kind) => (
          <span class="tree-changed" data-writer={kind()} role="img" aria-label="Unseen changes" />
        )}</Show>
        <Show when={p.page.template}><span class="tree-note">template</span></Show>
        <Show when={refusals().get(p.page.id)}>{(reason) => <span class="draft-error" title={reason()}>Not saved</span>}</Show>
      </>}>
        <input
          class="rename"
          enterkeyhint="done"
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
  const [menuBody, setMenuBody] = createSignal<{ id: string; body: string | null } | null>(null);
  function rowOf(e: Event) {
    const el = (e.target as Element | null)?.closest?.<HTMLElement>("[data-menu-trigger]");
    const id = el?.dataset.pageId;
    const page = id ? props.store.pages.get(id) ?? props.store.pages.get(props.store.serverId(id)) : undefined;
    return el && page ? { page, el } : null;
  }
  function aim(e: Event) {
    if (!menuOpen()) setMenuRow(rowOf(e));
  }
  // Opened with a key, the menu starts on its first item.
  let menuByKey = false;
  const menuShown = (e: Event) => { if (menuByKey) pickFirst(e); };
  function menuOpenChange(open: boolean) {
    setMenuOpen(open);
    if (!open) menuByKey = false;
    const page = menuRow()?.page;
    if (open && page && page.body == null) {
      void listedBody(props.store, page).then((body) => { if (menuRow()?.page.id === page.id) setMenuBody({ id: page.id, body }); });
    }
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

  // The tree is one Tab stop: the row last focused, else the open note,
  // else the first row. Arrow keys move between rows and open or close
  // folders; a row's star and actions are in its menu (Shift+F10).
  let treeEl: HTMLElement | undefined;
  let lastRow: HTMLElement | null = null;
  const rows = () => [...(treeEl?.querySelectorAll<HTMLElement>(ROWS) ?? [])];
  // The row the event was sent to itself, not to a control in it.
  const rowItself = (e: Event) => (e.target instanceof HTMLElement && e.target.matches(ROWS) ? e.target : null);
  function rove() {
    if (!treeEl) return;
    const all = rows();
    const current = (lastRow?.isConnected ? lastRow : null) ?? all.find((r) => r.getAttribute("aria-current") === "page") ?? all[0];
    for (const r of all) r.tabIndex = r === current ? 0 : -1;
    for (const b of treeEl.querySelectorAll<HTMLElement>(".tree-star, .tree-menu")) b.tabIndex = -1;
  }
  onMount(() => {
    rove();
    const watch = new MutationObserver(rove);
    watch.observe(treeEl!, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-current"] });
    onCleanup(() => watch.disconnect());
  });
  function rowFocused(e: FocusEvent) {
    const row = rowItself(e);
    if (!row) return;
    lastRow = row;
    rove();
  }
  function arrowKey(e: KeyboardEvent) {
    const row = rowItself(e);
    if (!row || e.altKey || e.ctrlKey || e.metaKey) return;
    const all = rows();
    const at = all.indexOf(row);
    // A letter goes to the next row that starts with it. It is the tree's also
    // when no row does, so that it never starts something on the screen.
    if (/^[\p{L}\p{N}]$/u.test(e.key) && !e.isComposing && !listShortcut(e) && !appShortcut(e)) {
      e.preventDefault();
      const letter = e.key.toLowerCase();
      [...all.slice(at + 1), ...all.slice(0, at)].find((r) => r.querySelector(".title")?.textContent?.trim().toLowerCase().startsWith(letter))?.focus();
      return;
    }
    if (e.shiftKey) return;
    const moves: Record<string, HTMLElement | undefined> = { ArrowDown: all[at + 1], ArrowUp: all[at - 1], Home: all[0], End: all.at(-1) };
    const next = moves[e.key];
    if (next) {
      e.preventDefault();
      next.focus();
    } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      // As in a tree: Right opens a folder, then goes to its first row; Left
      // closes it, then goes to the row it sits in.
      const level = Number(row.getAttribute("aria-level"));
      const expanded = row.getAttribute("aria-expanded");
      const right = e.key === "ArrowRight";
      const id = row.dataset.treeGroup ?? rowOf(e)?.page.id;
      e.preventDefault();
      if (expanded === (right ? "false" : "true")) { if (id) saveOpen(id, right); }
      else if (right && expanded === "true") { if (Number(all[at + 1]?.getAttribute("aria-level")) > level) all[at + 1]!.focus(); }
      else if (!right) all.slice(0, at).reverse().find((r) => Number(r.getAttribute("aria-level")) < level)?.focus();
    }
  }

  // Shift+F10 and the ContextMenu key open the focused row's menu.
  function menuKey(e: KeyboardEvent) {
    if (e.key !== "ContextMenu" && !(e.key === "F10" && e.shiftKey)) return;
    const row = rowOf(e);
    if (!row || e.target !== row.el) return;
    e.preventDefault();
    menuByKey = true;
    openAt(row.el, row.el);
  }

  function MenuButton(p: { page: Page }) {
    return (
      <button type="button" class="tree-menu" aria-label={`${noteTitle(p.page)} actions`} onClick={openMenu} onPointerDown={(e) => e.stopPropagation()}>
        <Ellipsis size={16} />
      </button>
    );
  }

  // A right-click on one of several selected rows acts on all of them.
  const bulk = (p: Page) => {
    const ref = { kind: "page", id: p.id };
    return selection.count() > 1 && selection.has(ref) ? selection.menu() : null;
  };

  function Menu(p: { page: Page }) {
    const noteRow = () => isNoteOrCanvas(p.page);
    const watch = () => {
      const fetched = menuBody();
      const body = p.page.body ?? (fetched?.id === p.page.id ? fetched.body : null);
      return body == null ? null : watchItem(props.store, { body });
    };
    const focusRow = (e: Event) => { const el = menuRow()?.el; if (el?.isConnected) { e.preventDefault(); el.focus(); } };
    return (
      <Show when={bulk(p.page)} fallback={
      <ContextMenuContent sheet={noteTitle(p.page)} onOpenAutoFocus={menuShown} onCloseAutoFocus={focusRow}>
        <Show when={p.page.kind !== "section" && !selection.has({ kind: "page", id: p.page.id })}>
          <ContextMenuItem onSelect={() => selection.toggle({ kind: "page", id: p.page.id })}><CheckSquare size={16} />Select</ContextMenuItem>
        </Show>
        <Show when={noteRow()} fallback={
          <>
            <ContextMenuItem onSelect={() => newPage(p.page)}><FilePlus size={16} />New note</ContextMenuItem>
            <ContextMenuItem onSelect={() => create("folder", p.page)}><FolderPlus size={16} />New folder</ContextMenuItem>
          </>
        }>
          <ContextMenuItem onSelect={() => props.nav.page(p.page.id)}><FileText size={16} />Open</ContextMenuItem>
          <Show when={props.nav.openTab}>
            <ContextMenuItem onSelect={() => props.nav.openTab!(`page/${p.page.id}`)}><PanelTop size={16} />Open in new tab</ContextMenuItem>
          </Show>
        </Show>
        <ContextMenuSeparator />
        <ContextMenuItem {...(p.page.locked !== undefined && { disabled: p.page.locked })} onSelect={() => startRename(p.page, !!menuRow()?.el.classList.contains("starred"))}>
          <Pencil size={16} />Rename
          <Show when={p.page.locked}><span class="ml-auto text-xs opacity-60">No key on this device</span></Show>
        </ContextMenuItem>
        <Show when={noteRow()} fallback={
          <Show when={p.page.kind !== "section"}>
            <ContextMenuItem onSelect={() => changeIcon(p.page)}><Smile size={16} />{p.page.icon ? "Change icon" : "Add icon"}</ContextMenuItem>
          </Show>
        }>
          <ContextMenuItem onSelect={() => star(p.page)}>
            <Star size={16} />{p.page.favorite ? "Unstar" : "Star"}
          </ContextMenuItem>
        </Show>
        <Show when={noteRow() && watch()}>{(w) => (
          <ContextMenuItem onSelect={w().run}><Dynamic component={w().glyph} size={16} />{w().label}</ContextMenuItem>
        )}</Show>
        <Show when={destinations(p.page).length}>
          <ContextMenuSub overlap gutter={4}>
            <ContextMenuSubTrigger><FolderInput size={16} />Move to</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <For each={destinations(p.page)}>{(d) => (
                <ContextMenuItem onSelect={() => { movePage(props.store, p.page.id, d.id); const into = d.id && props.store.pages.get(d.id); if (into) toggle(into, true); }}>{d.label}</ContextMenuItem>
              )}</For>
            </ContextMenuSubContent>
          </ContextMenuSub>
        </Show>
        {/* Used less often than the rest, so behind one item. */}
        <Show when={noteRow()}>
          <ContextMenuSub overlap gutter={4}>
            <ContextMenuSubTrigger><Ellipsis size={16} />More</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <ContextMenuItem onSelect={() => changeIcon(p.page)}><Smile size={16} />{p.page.icon ? "Change icon" : "Add icon"}</ContextMenuItem>
              <ContextMenuItem onSelect={() => duplicatePage(props.store, p.page, props.nav.page)}><Copy size={16} />{p.page.template ? "New note from template" : "Duplicate"}</ContextMenuItem>
              <ContextMenuItem onSelect={() => setTemplate(props.store, p.page.id, !p.page.template)}>
                <LayoutTemplate size={16} />{p.page.template ? "Stop using as template" : "Use as template"}
              </ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
        </Show>
        <ContextMenuSeparator />
        {/* Both can be undone, so neither is shown as dangerous. */}
        <ContextMenuItem onSelect={() => archivePage(props.store, p.page)}>
          <Show when={noteRow()} fallback={<><Trash2 size={16} />Delete</>}><Archive size={16} />Archive</Show>
        </ContextMenuItem>
      </ContextMenuContent>
      }>{(entries) => (
        <ContextMenuContent sheet={`${selection.count()} selected`} onOpenAutoFocus={menuShown} onCloseAutoFocus={focusRow}>
          <BulkItems entries={entries()()} />
        </ContextMenuContent>
      )}</Show>
    );
  }

  function star(p: Page) {
    attempt(() => props.store.favoritePage(p.id));
  }

  function StarButton(p: { page: Page }) {
    const label = () => (p.page.favorite ? "Unstar" : "Star");
    return (
      <button type="button" class="tree-star" aria-label={`${label()} ${noteTitle(p.page)}`} title={label()} aria-pressed={p.page.favorite ? "true" : "false"}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); star(p.page); }} onPointerDown={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
        <Star size={16} fill={p.page.favorite ? "currentColor" : "none"} />
      </button>
    );
  }

  // A note or canvas row. In the starred list (`starred`) a filled star
  // takes the glyph's place and the row has no children under it. A row under
  // a month (`day`) has little room in the sidebar, so there it leaves out its
  // icon and the star, which is in its menu.
  function NoteRow(p: { page: Page; depth: number; level: number; starred?: boolean; day?: boolean }) {
    const sidebarDay = () => !!p.day && !props.detail;
    return (
      <a
        data-menu-trigger
        data-page-id={p.page.id}
        role="treeitem"
        aria-level={p.level}
        class="tree-row note"
        classList={{ starred: !!p.starred, day: sidebarDay() }}
        style={{ "--depth": p.depth }}
        href={`#/page/${p.page.id}`}
        aria-current={props.active === p.page.id ? "page" : undefined}
        // With the double-click preference on, the click opener already opens
        // the second click in a new tab.
        onDblClick={(e: MouseEvent) => { e.preventDefault(); if (!doubleClickOpensTab(props.store.preferences)) props.nav.openTab?.(`page/${p.page.id}`); }}
        onKeyDown={(e: KeyboardEvent) => { if (e.key === "F2" && e.target === e.currentTarget) { e.preventDefault(); startRename(p.page, !!p.starred); } }}
        {...draggable({ type: "page", page_id: p.page.id }, noteTitle(p.page))}
      >
        <Show when={!sidebarDay()}>
          <span class="glyph">{p.starred ? <Star size={16} fill="currentColor" /> : p.page.icon || (p.page.kind === "canvas" ? <LayoutDashboard size={16} /> : <FileText size={16} />)}</span>
        </Show>
        <Title page={p.page} starred={!!p.starred} />
        <Show when={!p.starred && !sidebarDay()}><StarButton page={p.page} /></Show>
        <Show when={props.detail}>
          <Show when={p.page.tags?.length}>
            <span class="tags">
              <For each={p.page.tags.slice(0, 3)}>{(tag) => <span class={tagChipClass(tagColors()[tag])} data-tag-menu={tag}>{tag}</span>}</For>
            </span>
          </Show>
          <span class="when">{fmtRelative(editedAt(p.page), "short")}</span>
        </Show>
        <MenuButton page={p.page} />
      </a>
    );
  }

  function FolderNode(p: { page: Page; depth: number; level: number }) {
    return (
      <div class="tree-folder">
        <div
          data-menu-trigger
          data-page-id={p.page.id}
          class="tree-row folder"
          style={{ "--depth": p.depth }}
          role="treeitem"
          aria-level={p.level}
          tabIndex={0}
          aria-expanded={isOpen(p.page)}
          ref={(el) => target(el, () => p.page)}
          onClick={(e) => clickToggle(e, p.page)}
          onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter") toggle(p.page); else if (e.key === "F2") { e.preventDefault(); startRename(p.page); } }}
          {...draggable({ type: "folder", page_id: p.page.id }, p.page.title)}
        >
          <ChevronRight size={12} class="chevron" />
          <span class="glyph">{p.page.icon || (isOpen(p.page) ? <FolderOpen size={16} /> : <Folder size={16} />)}</span>
          <Title page={p.page} />
          <MenuButton page={p.page} />
        </div>
        <Show when={isOpen(p.page)}>
          <Show when={isDailyFolder(p.page)} fallback={<Nodes list={children(p.page.id)} depth={p.depth + 1} level={p.level + 1} />}>
            <DailyNodes folder={p.page} depth={p.depth + 1} level={p.level + 1} />
          </Show>
        </Show>
      </div>
    );
  }

  // The "Daily notes" folder's contents: its subfolders, its daily notes by
  // year and month, then its other notes. The groups are only drawn here; the
  // notes sit directly in the folder.
  function DailyNodes(p: { folder: Page; depth: number; level: number }) {
    const held = createMemo(() => groupDailyNotes(children(p.folder.id)));
    // Years and months are listed as strings, so For keeps a group's row when
    // the notes in it change.
    const months = () => [...held().months.keys()];
    const years = () => [...new Set(months().map((month) => month.slice(0, 4)))];
    return (
      <>
        <Nodes list={held().rest.filter((page) => !isNoteOrCanvas(page))} depth={p.depth} level={p.level} />
        <For each={years()}>{(year) => (
          <DailyGroup folder={p.folder} period={year} label={year} depth={p.depth} level={p.level}>
            <For each={months().filter((month) => month.startsWith(year))}>{(month) => (
              <DailyGroup folder={p.folder} period={month} label={MONTHS_LONG[Number(month.slice(5)) - 1]!} depth={p.depth + 1} level={p.level + 1}>
                <Nodes list={held().months.get(month) ?? []} depth={p.depth + 2} level={p.level + 2} days />
              </DailyGroup>
            )}</For>
          </DailyGroup>
        )}</For>
        <Nodes list={held().rest.filter(isNoteOrCanvas)} depth={p.depth} level={p.level} />
      </>
    );
  }

  // A year ("2026") or month ("2026-12") row. It is not a page, so it has no
  // data-page-id, which would make it selectable, and no menu.
  function DailyGroup(p: { folder: Page; period: string; label: string; depth: number; level: number; children: JSX.Element }) {
    const id = () => DAILY_GROUP + p.period;
    const opened = () => open()[id()] ?? today().startsWith(p.period);
    return (
      <div class="tree-folder">
        <div
          data-tree-group={id()}
          data-folder-id={p.folder.id}
          class="tree-row folder"
          style={{ "--depth": p.depth }}
          role="treeitem"
          aria-level={p.level}
          tabIndex={0}
          aria-expanded={opened()}
          ref={(el) => target(el, () => p.folder)}
          onClick={(e) => { if (e.detail !== 2) saveOpen(id(), !opened()); }}
          onKeyDown={(e) => { if (e.key === "Enter") saveOpen(id(), !opened()); }}
        >
          <ChevronRight size={12} class="chevron" />
          <span class="glyph">{opened() ? <FolderOpen size={16} /> : <Folder size={16} />}</span>
          <span class="title">{p.label}</span>
        </div>
        <Show when={opened()}>{p.children}</Show>
      </div>
    );
  }

  // A double click toggles a folder or section once: its second click is
  // skipped. Renaming is F2 or the menu.
  function clickToggle(e: MouseEvent, p: Page) {
    if (e.detail !== 2 && renaming() !== p.id) toggle(p);
  }

  const starred = createMemo(() => (props.favorites ? store().pageList.filter((p) => p.favorite && isNoteOrCanvas(p)).sort((a, b) => noteTitle(a).localeCompare(noteTitle(b))) : []), undefined, { equals: sameList });

  // `depth` indents; `level` is the tree level a screen reader announces,
  // which counts the section a row sits in.
  function Nodes(p: { list: Page[]; depth: number; level: number; days?: boolean }) {
    return (
      <For each={p.list}>{(page) => (
        <Show when={isNoteOrCanvas(page)} fallback={<FolderNode page={page} depth={p.depth} level={p.level} />}>
          <NoteRow page={page} depth={p.depth} level={p.level} day={!!p.days} />
          <Nodes list={children(page.id)} depth={p.depth + 1} level={p.level + 1} />
        </Show>
      )}</For>
    );
  }

  return (
    <>
    <ContextMenu onOpenChange={menuOpenChange}>
    <ContextMenuTrigger
      as="div"
      class="page-tree"
      role={top().length || starred().length ? "tree" : undefined}
      aria-label="Notes"
      aria-multiselectable={top().length || starred().length ? "true" : undefined}
      classList={{ detail: !!props.detail }}
      ref={(el: HTMLElement) => { treeEl = el; target(el, () => null); selection.attach(el); }}
      disabled={!menuRow()}
      onContextMenu={aim}
      onPointerDown={aim}
      onKeyDown={(e: KeyboardEvent) => { menuKey(e); arrowKey(e); }}
      onFocusIn={rowFocused}
    >
      <Show when={starred().length}>
        <div class="favorites" role="group" aria-label="Starred notes">
          <For each={starred()}>{(page) => <NoteRow page={page} depth={0} level={1} starred />}</For>
        </div>
      </Show>
      <Nodes list={loose()} depth={0} level={1} />
      <For each={sections()}>{(section) => (
        <section class="tree-section">
          <div
            data-menu-trigger
            data-page-id={section.id}
            class="tree-section-head"
            role="treeitem"
            aria-level={1}
            tabIndex={0}
            aria-expanded={isOpen(section)}
            ref={(el) => target(el, () => section)}
            onClick={(e) => clickToggle(e, section)}
            onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter") toggle(section); else if (e.key === "F2") { e.preventDefault(); startRename(section); } }}
          >
            <ChevronRight size={12} class="chevron" />
            <Title page={section} />
            <MenuButton page={section} />
          </div>
          <Show when={isOpen(section)}>
            <Nodes list={children(section.id)} depth={0} level={2} />
            <Show when={!children(section.id).length}><EmptyState size="line" title="Drag notes or folders here" /></Show>
          </Show>
        </section>
      )}</For>
      <Show when={!top().length}>
        <EmptyState size="line" title="No notes yet" />
        <Show when={props.pointAtNewNote}>
          <div class="hand-note is-new-note" ref={(el) => void import("~/ui/hand-note").then((m) => m.drawHandNote(el, "Start with New note"), () => {})} />
        </Show>
      </Show>
    </ContextMenuTrigger>
    <Show when={menuRow()?.page} keyed>{(page) => <Menu page={page} />}</Show>
    </ContextMenu>
    <SelectionSlot list={selection} store={props.store} />
    </>
  );
}

// The selection's actions (actions/bulk.ts) as rows of the tree's own context menu.
function BulkItems(props: { entries: MenuEntry[] }) {
  const icon = (glyph: Action["glyph"]) => (glyph && typeof glyph !== "string" ? <Dynamic component={glyph} size={16} /> : null);
  return (
    <For each={props.entries}>{(entry) => (
      entry === SEPARATOR ? <ContextMenuSeparator />
        : isGroup(entry) ? (
          <Show when={entry.items.length}>
            <ContextMenuSub overlap gutter={4}>
              <ContextMenuSubTrigger>{icon(entry.glyph)}{entry.label}</ContextMenuSubTrigger>
              <ContextMenuSubContent>
                <For each={entry.items}>{(item) => <ContextMenuItem onSelect={() => item.run()}>{item.label}</ContextMenuItem>}</For>
              </ContextMenuSubContent>
            </ContextMenuSub>
          </Show>
        )
        : <ContextMenuItem onSelect={() => entry.run()}>{icon(entry.glyph)}{entry.label}</ContextMenuItem>
    )}</For>
  );
}

const sameList = <T,>(a: T[], b: T[]) => a.length === b.length && a.every((x, i) => x === b[i]);

function sameTree(a: Map<string, Page[]>, b: Map<string, Page[]>) {
  if (a.size !== b.size) return false;
  for (const [key, list] of a) {
    const other = b.get(key);
    if (!other || !sameList(list, other)) return false;
  }
  return true;
}
