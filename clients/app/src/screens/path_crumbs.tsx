import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type JSX } from "solid-js";
import { ChevronDown, Copy, FolderOpen } from "lucide-solid";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { fileName } from "../note_links";
import { attempt, notice } from "../notify";
import { inTauri } from "../platform";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Page } from "../types";

export interface PathFolder { id: string; name: string }
export interface PagePath { folders: PathFolder[]; file: string; rel: string }

// A note's place in the workspace folder: the folders over it and its file
// name, as the folder on disk names them (vault.ts pagePath). Sections have
// no folder on disk. A second file of the same name, which the folder
// numbers " (2)", shows without the number. `onDisk` false leaves off ".md".
export function pagePathOf(pages: ReadonlyMap<string, Page>, id: string, onDisk = true): PagePath | null {
  const page = pages.get(id);
  if (!page || page.kind === "folder" || page.kind === "section") return null;
  const folders: PathFolder[] = [];
  for (let p = page.parent_id ? pages.get(page.parent_id) : undefined; p && folders.length < 50; p = p.parent_id ? pages.get(p.parent_id) : undefined) {
    if (p.kind !== "section") folders.unshift({ id: p.id, name: fileName(p.title) });
  }
  const file = fileName(page.title) + (page.kind === "canvas" ? ".canvas" : onDisk ? ".md" : "");
  return { folders, file, rel: [...folders.map((f) => f.name), file].join("/") };
}

// How many folders, counted from the first, fold into "…" so the path fits
// `room`. `head` is the workspace segment, `more` the "…" segment, and
// every width includes the separator before it. When all folders fold and
// the path is still too wide, the file name gives way.
function foldCount(room: number, head: number, folders: number[], file: number, more: number): number {
  const total = (from: number) => folders.slice(from).reduce((a, w) => a + w, 0);
  if (head + total(0) + file <= room) return 0;
  for (let k = 1; k < folders.length; k++) if (head + more + total(k) + file <= room) return k;
  return folders.length;
}

const pageId = (route: string) => {
  const [head, id] = route.split("/");
  return head === "page" && id && id !== "new" ? id : null;
};

// The header's path: the workspace, then for a note each folder over it and
// its file name. Folders open in the Notes panel; the file name has Copy
// path and, in the desktop app with a workspace folder, Show in folder.
// On a view reached from a collection's tile, Collections and its name (`listed`).
// On the tab of an extension that isn't installed, its name (`missing`).
export function PathCrumbs(props: { store: Store; route: () => string; listed?: string | undefined; missing?: string | undefined; workspace: JSX.Element; reveal: (folderId: string) => void }) {
  const store = useStore(props.store);
  const path = createMemo(() => {
    store();
    const id = pageId(props.route());
    return id ? pagePathOf(props.store.pages, props.store.serverId(id), !!props.store.vault?.enabled) : null;
  }, null, { equals: (a, b) => a?.rel === b?.rel && a?.folders.map((f) => f.id).join() === b?.folders.map((f) => f.id).join() });
  const [folded, setFolded] = createSignal(0);
  const shown = () => path()?.folders.slice(folded()) ?? [];
  const hidden = () => path()?.folders.slice(0, folded()) ?? [];
  const vault = () => store().vault;
  const absolute = (rel: string) => {
    const v = vault();
    return v?.enabled && v.path ? `${v.path.replace(/\/+$/, "")}/${rel}` : rel;
  };
  const copyPath = (rel: string) => attempt(async () => {
    await navigator.clipboard.writeText(absolute(rel));
    notice({ text: "Path copied" });
  });
  const showInFolder = (p: PagePath) => {
    const v = vault();
    const open: ((path: string) => Promise<void>) | undefined = v?.fs.openFolder;
    if (!open) return;
    const dir = p.folders.map((f) => f.name).join("/");
    void attempt(() => open(dir ? `${v.path.replace(/\/+$/, "")}/${dir}` : v.path));
  };
  const canShow = () => inTauri() && !!vault()?.enabled && !!vault()?.fs.openFolder;

  // Widths are measured with nothing folded, once per path; a resize only
  // folds again from them.
  let nav: HTMLElement | undefined;
  let widths: { head: number; folders: number[]; file: number; more: number } | null = null;
  const measure = () => {
    if (!nav || !path()) return;
    const seg = (el: Element | null) => (el instanceof HTMLElement ? el.offsetWidth : 0);
    widths = {
      head: seg(nav.querySelector(".crumb-head")),
      folders: [...nav.querySelectorAll(".crumb-folder")].map(seg),
      file: seg(nav.querySelector(".crumb-file-full")),
      more: 28
    };
  };
  const fit = () => {
    const p = path();
    if (!nav || !p || !widths || !p.folders.length) return setFolded(0);
    setFolded(foldCount(nav.clientWidth, widths.head, widths.folders, widths.file, widths.more));
  };
  createEffect(on(path, () => {
    setFolded(0);
    widths = null;
    requestAnimationFrame(() => { measure(); fit(); });
  }));
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (!widths) measure(); fit(); }) : null;
  onCleanup(() => observer?.disconnect());

  const sep = () => <span class="crumb-sep" aria-hidden="true">/</span>;
  return (
    <nav class="path-crumbs" aria-label="Path" title={path() ? absolute(path()!.rel) : undefined} ref={(el) => { nav = el; observer?.observe(el); }}>
      <span class="crumb-head">{props.workspace}</span>
      <Show when={!path() && (props.listed || props.missing)}>{(name) => <>
        <Show when={props.listed}><span class="crumb-up">{sep()}<a class="crumb" href="#/collections" title="Collections"><span class="crumb-file-name">Collections</span></a></span></Show>
        <span class="crumb-file">{sep()}<span class="crumb current" aria-current="page" title={name()}><span class="crumb-file-name">{name()}</span></span></span>
      </>}</Show>
      <Show when={path()}>{(p) => <>
        <Show when={hidden().length}>
          <span class="crumb-more">{sep()}
            <DropdownMenu>
              <DropdownMenuTrigger as="button" type="button" class="crumb" aria-label={`${hidden().length} more folders`}>…</DropdownMenuTrigger>
              <DropdownMenuContent>
                <For each={hidden()}>{(f) => <DropdownMenuItem onSelect={() => props.reveal(f.id)}>{f.name}</DropdownMenuItem>}</For>
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        </Show>
        <For each={shown()}>{(f) => (
          <span class="crumb-folder">{sep()}<button type="button" class="crumb" title={`Show ${f.name} in Notes`} onClick={() => props.reveal(f.id)}>{f.name}</button></span>
        )}</For>
        <span class="crumb-file">{sep()}
          <DropdownMenu>
            <DropdownMenuTrigger as="button" type="button" class="crumb current" aria-current="page">
              <span class="crumb-file-name">{p().file}</span><ChevronDown size={12} aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onSelect={() => void copyPath(p().rel)}><Copy size={16} aria-hidden="true" />Copy path</DropdownMenuItem>
              <Show when={canShow()}>
                <DropdownMenuItem onSelect={() => showInFolder(p())}><FolderOpen size={16} aria-hidden="true" />Show in folder</DropdownMenuItem>
              </Show>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
        {/* The file segment at full width, for measuring only. */}
        <span class="crumb-file-full" aria-hidden="true">{sep()}<span class="crumb">{p().file}</span></span>
      </>}</Show>
    </nav>
  );
}

// The shell's way to show a folder in the Notes panel, or in the drawer on
// a phone, for the path line inside a note.
let revealer: ((folderId: string) => void) | null = null;
export function onReveal(fn: (folderId: string) => void) {
  revealer = fn;
  return () => { if (revealer === fn) revealer = null; };
}

// The phone's line over a note's title: its folders, cut from the left.
export function PathLine(props: { store: Store; pageId: string }) {
  const store = useStore(props.store);
  const folders = () => (store(), pagePathOf(props.store.pages, props.store.serverId(props.pageId))?.folders ?? []);
  const [cut, setCut] = createSignal(false);
  let line: HTMLElement | undefined;
  let inner: HTMLElement | undefined;
  const check = () => { if (line && inner) setCut(inner.offsetWidth > line.clientWidth + 1); };
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(check) : null;
  onCleanup(() => observer?.disconnect());
  return (
    <Show when={folders().length}>
      <nav class="path-line" aria-label="Path" data-cut={cut() || undefined} title={folders().map((f) => f.name).join("/")} ref={(el) => { line = el; observer?.observe(el); }}>
        <span class="path-line-inner" ref={(el) => { inner = el; observer?.observe(el); queueMicrotask(check); }}>
          <For each={folders()}>{(f, i) => <>
            <Show when={i()}><span aria-hidden="true">/</span></Show>
            <button type="button" onClick={() => revealer?.(f.id)}>{f.name}</button>
          </>}</For>
        </span>
      </nav>
    </Show>
  );
}
