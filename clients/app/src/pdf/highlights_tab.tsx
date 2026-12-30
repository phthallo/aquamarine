// The tab "Highlights" of Saved (extensions/view.tsx): the workspace's
// highlights by file, also of files that aren't in Saved.
import { createMemo, createResource, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Search, X } from "lucide-solid";
import { Button } from "~/ui/button";
import { EmptyState, NothingMatches } from "~/ui/empty-state";
import { IconButton } from "~/ui/icon-button";
import { MoreButton } from "~/ui/more-list";
import type { StoredRecord } from "../collection_keys";
import { hostFor, savesFiles } from "../extensions/hosts";
import { searchKey } from "../keys";
import { attempt, undoNote } from "../notify";
import { savedItems, type ItemData } from "../saved";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "../screens/shell";
import { Pick } from "../screens/collections";
import { LoadState } from "../screens/load_state";
import { MoreMenu } from "../screens/settings/row";
import { allHighlights, removeHighlight, restoreHighlight, type ListedHighlight } from "./highlights";
import "../styles/highlights_tab.css";

const PAGE = 100;

interface Loaded { highlights: ListedHighlight[]; items: StoredRecord[] }
interface Group { file: string; shown: ListedHighlight[] }

// Records other than an array of tags, such as an older one, have none.
const tagsOf = (tags: unknown) => (Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : []);

export default function HighlightsTab(props: { store: Store; nav: Nav; onPainted?: (() => void) | undefined }) {
  const store = useStore(props.store);
  const { attachments } = props.store;
  let field!: HTMLInputElement;
  const [query, setQuery] = createSignal("");
  const [tag, setTag] = createSignal("");
  const [limit, setLimit] = createSignal(PAGE);
  const [error, setError] = createSignal<string | null>(null);

  // Read again when a record changes, here or elsewhere, and when the
  // connection is back.
  const version = createMemo(() => `${store().generation} ${store().extensionRecordsVersion} ${store().offline}`);
  const [read, { refetch }] = createResource<Loaded | undefined, string>(version, async (_, { value }) => {
    try {
      const [highlights, items] = await Promise.all([
        allHighlights(props.store),
        savedItems(hostFor(props.store)!),
        attachments.loaded || store().offline ? null : attachments.load()
      ]);
      setError(null);
      return { highlights, items };
    } catch (e) {
      setError((e as Error).message);
      return value;
    }
  });
  const data = () => read.latest;

  const [files, setFiles] = createSignal(0);
  onCleanup(attachments.watch(() => setFiles((n) => n + 1)));
  const fileOf = (id: string) => (files(), store(), attachments.get(id));

  // The tags of a file's item in Saved count for its highlights.
  const saved = createMemo(() => new Map((data()?.items ?? []).flatMap((r) => {
    const { attachment } = r.data as unknown as ItemData;
    return attachment ? [[attachment, tagsOf(r.tags)] as const] : [];
  })));
  const tagged = (h: ListedHighlight) => [...tagsOf(h.tags), ...(saved().get(h.file) ?? [])];
  const tags = createMemo(() => [...new Set((data()?.highlights ?? []).flatMap(tagged))].sort((a, b) => a.localeCompare(b)));
  // A tag that went away filters nothing.
  const picked = () => (tags().includes(tag()) ? tag() : "");

  // The file highlighted last comes first, its highlights in reading order.
  const groups = createMemo((): Group[] => {
    const by = new Map<string, ListedHighlight[]>();
    for (const h of data()?.highlights ?? []) {
      const list = by.get(h.file);
      if (list) list.push(h);
      else by.set(h.file, [h]);
    }
    const words = query().trim().toLowerCase();
    const latest = (list: ListedHighlight[]) => list.reduce((at, h) => (h.at > at ? h.at : at), "");
    return [...by].map(([file, list]) => {
      list.sort((a, b) => a.page - b.page || (a.rects[0]?.[1] ?? 0) - (b.rects[0]?.[1] ?? 0));
      const name = fileOf(file)?.name.toLowerCase() ?? "";
      const has = (h: ListedHighlight) => (!picked() || tagged(h).includes(picked()))
        && (!words || [name, h.quote.toLowerCase(), h.note?.toLowerCase() ?? ""].some((t) => t.includes(words)));
      return { file, shown: list.filter(has), at: latest(list) };
    }).filter((g) => g.shown.length).sort((a, b) => b.at.localeCompare(a.at) || a.file.localeCompare(b.file));
  });
  const total = () => groups().reduce((n, g) => n + g.shown.length, 0);
  const cut = createMemo(() => {
    let left = limit();
    return groups().flatMap((g) => {
      if (left <= 0) return [];
      const rows = g.shown.slice(0, left);
      left -= rows.length;
      return [{ file: g.file, count: g.shown.length, rows }];
    });
  });
  const narrow = (set: () => void) => { set(); setLimit(PAGE); };

  const open = (h: ListedHighlight) => void import("../screens/file_view").then((m) => m.openFile(props.store, fileOf(h.file)!.name, props.nav, h.id));
  const add = (file: string) => void attempt(async () => (await import("../saved_files")).saveFile(props.store, fileOf(file)!.name));
  async function remove(h: ListedHighlight) {
    if (!(await attempt(() => removeHighlight(props.store, h.id)))) return;
    undoNote("Removed a highlight", () => restoreHighlight(props.store, h), () => removeHighlight(props.store, h.id));
  }

  const key = (e: KeyboardEvent) => { if (field?.checkVisibility?.() !== false) searchKey(e, () => field); };
  onMount(() => {
    window.addEventListener("keydown", key);
    props.onPainted?.();
  });
  onCleanup(() => window.removeEventListener("keydown", key));

  return (
    <div class="highlights-tab" aria-busy={read.loading}>
      <Show when={error()}><LoadState error={`Couldn't load highlights. ${error()}`} retry={() => void refetch()} /></Show>
      <Show when={data()} fallback={<Show when={!error()}><LoadState retry={() => void refetch()} /></Show>}>
        <Show when={data()!.highlights.length} fallback={<Show when={!error()}><EmptyState size="line" title="No highlights" /></Show>}>
          <div class="collections-find">
            <div class="collections-search">
              <Search size={16} aria-hidden="true" />
              <input ref={field} type="search" class="search-box" enterkeyhint="search" placeholder="Search highlights" aria-label="Search highlights" autocomplete="off" maxlength="200"
                value={query()} onInput={(e) => { const text = e.currentTarget.value; narrow(() => setQuery(text)); }} />
              <Show when={query()}>
                <IconButton label="Clear search" size="sm" onClick={() => { narrow(() => setQuery("")); field.focus(); }}><X size={16} aria-hidden="true" /></IconButton>
              </Show>
            </div>
            <div class="collections-filters">
              <Pick label="Tag" words={picked() ? `#${picked()}` : undefined} value={picked()}
                options={[{ value: "", label: "Any tag" }, ...tags().map((t) => ({ value: t, label: `#${t}` }))]} onPick={(t) => narrow(() => setTag(t))} />
            </div>
          </div>
          <For each={cut().map((g) => g.file)}>{(file, i) => {
            const group = () => cut().find((g) => g.file === file);
            const here = () => fileOf(file);
            const heading = () => `highlights-${file}`;
            return (
              <section aria-labelledby={heading()} data-first={i() === 0 ? "" : undefined}>
                <div class="highlights-file">
                  <h2 id={heading()} classList={{ missing: !here() }}>{here()?.name ?? "File not available"}</h2>
                  <span class="count">{group()?.count}</span>
                  <Show when={here() && !saved().has(file) && savesFiles(props.store)}>
                    <Button variant="link" size="sm" aria-label={`Add ${here()!.name} to Saved`} onClick={() => add(file)}>Add to Saved</Button>
                  </Show>
                </div>
                <ul>
                  <For each={group()?.rows}>{(h) => (
                    <li>
                      <button type="button" data-row class="highlights-row" disabled={!here()} onClick={() => open(h)}>
                        <span class="highlights-text">
                          <span class="highlights-quote">{h.quote}</span>
                          <Show when={h.note}><span class="highlights-note">{h.note}</span></Show>
                        </span>
                        <span class="highlights-page">Page {h.page}</span>
                      </button>
                      <MoreMenu label={`Actions for the highlight on page ${h.page}`} actions={[{ label: "Remove highlight", run: () => void remove(h) }]} />
                    </li>
                  )}</For>
                </ul>
              </section>
            );
          }}</For>
          <Show when={!total()}><NothingMatches words={query()} filters={!!picked()} /></Show>
          <Show when={total() > limit()}><MoreButton label="Show more" shown={limit()} onMore={() => setLimit((n) => n + PAGE)} class="collections-more" /></Show>
        </Show>
      </Show>
    </div>
  );
}
