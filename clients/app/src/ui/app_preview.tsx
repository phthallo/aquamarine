import { createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { Bell, ChevronDown, MessageCircle, NotebookPen, Plus, RefreshCw, Rows3, Search, FolderPlus, X } from "lucide-solid";
import { Store } from "../store";
import { isoDate } from "../format";
import { NAV } from "../screens/nav";
import { NARROW } from "./responsive";
import { SidebarNav } from "../screens/sidebar";
import { PageTree } from "../screens/page_tree";
import { TimelineScreen } from "../screens/today_timeline";
import { NOOP_NAV, previewRecords, timelineActions, type PreviewDay } from "./today_preview";
import { IconButton } from "./icon-button";
import { Logo } from "./logo";

// The app as it looks for a workspace set up with these answers: the real
// sidebar, page tree and Today timeline, drawn from an in-memory store with
// sample tasks and events, at a fixed time an hour and a half into the
// work hours. It is scaled to its box and inert, so nothing in it can be
// clicked or focused, and it never talks to a server.

// The size the app is drawn at before scaling: a laptop window, or a phone
// on a narrow screen, where the app's narrow layout takes over.
const WIDE = { width: 1180, height: 720 };
const PHONE = { width: 390, height: 760 };

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; }
  };
}

function previewStore(day: PreviewDay) {
  const store = new Store(memoryStorage());
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const date = isoDate(new Date());
  const fill = (next: PreviewDay) => {
    const { me, today, tasks, pages, now } = previewRecords(next, date, timezone);
    store.me = me;
    store.today = today;
    store.tasks = new Map(tasks.map((t) => [t.id, t]));
    store.pages = new Map(pages.map((p) => [p.id, p]));
    store.syncedAt = new Date();
    store.changed();
    return now;
  };
  return { store, fill };
}

// `highlight` rings the part of the app the current answer changes.
export function AppPreview(props: { day: PreviewDay; highlight?: "workspace" | "notes"; class?: string }) {
  const { store, fill } = previewStore(props.day);
  // The deep copy reads every answer, so the memo reruns when any changes.
  const now = createMemo(() => fill(JSON.parse(JSON.stringify(props.day)) as PreviewDay));

  const narrowQuery = window.matchMedia?.(NARROW);
  const [narrow, setNarrow] = createSignal(!!narrowQuery?.matches);
  const onNarrow = () => setNarrow(!!narrowQuery?.matches);
  narrowQuery?.addEventListener("change", onNarrow);
  onCleanup(() => narrowQuery?.removeEventListener("change", onNarrow));
  const size = () => (narrow() ? PHONE : WIDE);

  let box!: HTMLDivElement;
  const [scale, setScale] = createSignal(1);
  onMount(() => {
    const measure = () => setScale(Math.min(1, box.clientWidth / size().width));
    measure();
    if (typeof ResizeObserver !== "function") return;
    // The new scale changes the box's height, so it waits for the next frame
    // rather than resizing the box inside its own observer.
    let frame = 0;
    const observer = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); });
    onCleanup(() => cancelAnimationFrame(frame));
    observer.observe(box);
    onCleanup(() => observer.disconnect());
  });
  createEffect(() => { size(); if (box) setScale(Math.min(1, box.clientWidth / size().width)); });

  const items = NAV.map(([route, label, icon]) => ({ route, label, icon }));
  return (
    <div ref={box} class={`app-preview ${props.class ?? ""}`} style={{ height: `${size().height * scale()}px` }} aria-hidden="true" inert>
      <div class="app app-preview-frame" style={{ width: `${size().width}px`, height: `${size().height}px`, transform: `scale(${scale()})`, "--sidebar": "250px" }}>
        <header class="mobile-bar">
          <IconButton size="touch" label="Open sidebar"><Rows3 size={18} /></IconButton>
          <span class="workspace" classList={{ hl: props.highlight === "workspace" }}><Logo size={18} /><span class="name">{props.day.workspace}</span></span>
          <IconButton size="touch" label="Search and commands"><Search size={18} /></IconButton>
        </header>
        <aside class="side">
          <div class="head">
            <span class="workspace" classList={{ hl: props.highlight === "workspace" }}><Logo size={18} /><span class="name">{props.day.workspace || "Workspace"}</span><ChevronDown size={12} class="caret" aria-hidden="true" /></span>
            <IconButton label="Search and commands"><Search size={16} /></IconButton>
            <IconButton label="Notifications"><Bell size={16} /></IconButton>
            <IconButton label="Capture"><MessageCircle size={16} /></IconButton>
          </div>
          <SidebarNav store={store} items={items} route="today" go={() => {}} openTab={() => {}} />
          <div class="tree-head" classList={{ hl: props.highlight === "notes" }}>
            Notes
            <IconButton label="Daily note"><NotebookPen size={13} /></IconButton>
            <IconButton label="New section"><Rows3 size={13} /></IconButton>
            <IconButton label="New folder"><FolderPlus size={13} /></IconButton>
            <IconButton label="New note"><Plus size={14} /></IconButton>
          </div>
          <div class="tree"><PageTree store={store} nav={NOOP_NAV} /></div>
        </aside>
        <main class="content">
          <div class="workspace">
            <div class="leaf main-leaf">
              <div class="tabs">
                <div class="tab-list"><div class="tab-item"><span class="tab" aria-selected="true"><span class="label">Today</span></span><span class="close"><X size={14} /></span></div></div>
                <IconButton label="New tab"><Plus size={14} /></IconButton>
              </div>
              <div class="leaf-body">
                <div class="main">
                  <div class="page">
                    <TimelineScreen store={store} nav={NOOP_NAV} at={now()} actions={timelineActions} />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </main>
        <footer class="status"><span class="sync"><RefreshCw size={12} />Synced just now</span><span class="spacer" /></footer>
      </div>
    </div>
  );
}
