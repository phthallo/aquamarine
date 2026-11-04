import { createSignal, onCleanup, For, Show } from "solid-js";
import { ChevronRight, Ellipsis, FileText, Folder, FolderOpen } from "lucide-solid";
import { useStore } from "../solid";
import { isNote, type Store } from "../store";
import type { Page } from "../types";
import type { Nav } from "./shell";
import { draggable, dropTarget, type Payload } from "../dnd";
import { attempt } from "../notify";
import { fmtRelative } from "../format";
import { tagChipClass } from "../views/task_views";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/ui/dropdown-menu";

const OPEN_KEY = "aquamarine.page-tree.open";

type TreeNav = Pick<Nav, "page" | "newPage">;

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

  function rename(p: Page, title: string) {
    setRenaming(null);
    const next = title.trim();
    if (next && next !== p.title) attempt(() => props.store.updatePage(p.id, { title: next }));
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
        props.store.movePage(props.store.serverId(payload.page_id), into?.id ?? null);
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

  function Menu(p: { page: Page }) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger class="tree-menu" aria-label={`${p.page.title} actions`} onClick={(e: MouseEvent) => e.stopPropagation()}>
          <Ellipsis size={14} />
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={() => newPage(p.page)}>New page</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => create("folder", p.page)}>New folder</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setRenaming(p.page.id)}>Rename</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => attempt(() => props.store.archivePage(p.page.id))}>Archive</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  function NoteRow(p: { page: Page; depth: number }) {
    return (
      <a
        class="tree-row note"
        style={{ "--depth": p.depth }}
        href={`#/page/${p.page.id}`}
        aria-current={props.active === p.page.id ? "page" : undefined}
        {...draggable({ type: "page", page_id: p.page.id }, p.page.title)}
      >
        <span class="glyph">{p.page.icon || <FileText size={14} />}</span>
        <span class="title">{p.page.title || "Untitled"}</span>
        <Show when={props.detail}>
          <Show when={p.page.favorite}><span class="star" title="Favorite">★</span></Show>
          <Show when={p.page.tags?.length}>
            <span class="tags">
              <For each={p.page.tags.slice(0, 3)}>{(tag) => <span class={tagChipClass(store().tagColors[tag])}>{tag}</span>}</For>
            </span>
          </Show>
          <span class="when">{fmtRelative(p.page.updated_at)}</span>
        </Show>
      </a>
    );
  }

  function FolderNode(p: { page: Page; depth: number }) {
    return (
      <div class="tree-folder">
        <div
          class="tree-row folder"
          style={{ "--depth": p.depth }}
          role="button"
          tabIndex={0}
          aria-expanded={isOpen(p.page)}
          ref={(el) => target(el, () => p.page)}
          onClick={() => renaming() !== p.page.id && toggle(p.page)}
          onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) toggle(p.page); }}
          onDblClick={() => setRenaming(p.page.id)}
          {...draggable({ type: "folder", page_id: p.page.id }, p.page.title)}
        >
          <ChevronRight size={12} class="chevron" />
          <span class="glyph">{p.page.icon || (isOpen(p.page) ? <FolderOpen size={14} /> : <Folder size={14} />)}</span>
          <Title page={p.page} />
          <Show when={!isOpen(p.page) && children(p.page.id).length}>
            <span class="count">{children(p.page.id).length}</span>
          </Show>
          <Menu page={p.page} />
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
          <div
            class="tree-section-head"
            role="button"
            tabIndex={0}
            aria-expanded={isOpen(section)}
            ref={(el) => target(el, () => section)}
            onClick={() => renaming() !== section.id && toggle(section)}
            onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) toggle(section); }}
            onDblClick={() => setRenaming(section.id)}
          >
            <ChevronRight size={12} class="chevron" />
            <Title page={section} />
            <Menu page={section} />
          </div>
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
