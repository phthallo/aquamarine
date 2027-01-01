import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { ArrowLeft, ArrowRight, Bell, ChevronDown, Ellipsis, FolderPlus, LayoutGrid, Maximize2, Menu, PanelLeftClose, Plus, RefreshCw, Search, Settings, X } from "lucide-solid";
import { Store } from "../store";
import { memoryStorage } from "../store/shared";
import { isoDate } from "../format";
import { NAV } from "../screens/nav";
import { NARROW } from "./responsive";
import { SidebarNav } from "../screens/sidebar";
import { BottomNav } from "../screens/bottom_nav";
import { NextEvent } from "../screens/head_status";
import { PageTree } from "../screens/page_tree";
import { TimelineScreen } from "../screens/today_timeline";
import { NOOP_NAV, previewRecords, timelineActions, type PreviewDay } from "./today_preview";
import { SearchField } from "./search-field";
import { IconButton } from "./icon-button";
import { Logo } from "./logo";
import "../styles/app_head.css";

// The app as it looks for a workspace set up with these answers: the real
// sidebar, page tree and Today timeline, drawn from an in-memory store with
// sample tasks and events, at a fixed time an hour and a half into the
// work hours. It is scaled to its box and inert, so nothing in it can be
// clicked or focused, and it never talks to a server.

// The size the app is drawn at before scaling: a laptop window, or a phone
// on a narrow screen, where the app's narrow layout takes over.
const WIDE = { width: 1180, height: 720 };
const PHONE = { width: 390, height: 760 };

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
  // The phone rules key off data-phone, which the shell sets. Without a
  // shell (the sign-in pages) the preview sets it, and takes it off again.
  const root = document.documentElement;
  const ownsPhone = root.dataset.phone === undefined;
  if (ownsPhone) {
    createEffect(() => { root.dataset.phone = narrow() ? "on" : "off"; });
    onCleanup(() => { delete root.dataset.phone; });
  }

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
  // The workspace switcher at the start of the header's path, as in screens/shell.tsx.
  const workspace = () => (
    <button type="button" class="workspace" classList={{ hl: props.highlight === "workspace" }} aria-label={`Switch workspace: ${props.day.workspace || "Workspace"}`}>
      <span class="name">{props.day.workspace || "Workspace"}</span><ChevronDown size={12} class="caret" aria-hidden="true" />
    </button>
  );
  return (
    <div ref={box} class={`app-preview ${props.class ?? ""}`} style={{ height: `${size().height * scale()}px` }} aria-hidden="true" inert>
      <div class="app app-preview-frame" style={{ width: `${size().width}px`, height: `${size().height}px`, transform: `scale(${scale()})`, "--sidebar": "284px" }}>
        {/* The phone bar and the desktop sidebar of screens/shell.tsx. On a
            phone the workspace switcher is in the drawer and the bar names
            the screen. */}
        <header class="mobile-bar">
          <IconButton size="touch" label="Open sidebar"><Menu size={16} /></IconButton>
          <div class="pane-switch-slot"><div class="pane-title"><span>Today</span></div></div>
          <IconButton size="touch" label="Notifications"><Bell size={16} /></IconButton>
          <IconButton size="touch" label="Search and commands"><Search size={16} /></IconButton>
          <IconButton size="touch" label="More"><Ellipsis size={16} /></IconButton>
        </header>
        <Show when={!narrow()}>
          <header class="app-head">
            <span class="app-head-logo"><Logo size={18} /></span>
            <nav class="path-crumbs"><span class="crumb-head">{workspace()}</span></nav>
            <div class="head-search">
              <SearchField class="head-field" label="Search or run a command" placeholder="Search or run a command" tabIndex={-1} value="" onValue={() => {}} />
            </div>
            <div class="head-status">
              <div class="head-status-row">
                <NextEvent store={store} nav={NOOP_NAV} at={now()} />
                <IconButton label="Widgets"><LayoutGrid size={16} /></IconButton>
                <IconButton label="Notifications"><Bell size={16} /></IconButton>
              </div>
            </div>
          </header>
          <aside class="side rail">
            <div class="side-rail">
              <div class="rail-nav"><SidebarNav store={store} items={items} route="today" go={() => {}} openTab={() => {}} collapsed /></div>
            </div>
            <div class="side-panel">
              <div class="note-actions" classList={{ hl: props.highlight === "notes" }}>
                <div class="split-icon-btn labelled">
                  <button type="button" class="icon-btn split-icon-text"><Plus size={16} aria-hidden="true" /><span>New note</span></button>
                  <IconButton class="split-icon-more" label="More new items" aria-haspopup="menu"><ChevronDown size={12} /></IconButton>
                </div>
                <IconButton label="New folder"><FolderPlus size={16} /></IconButton>
              </div>
              <div class="tree"><PageTree store={store} nav={NOOP_NAV} favorites /></div>
            </div>
          </aside>
        </Show>
        <main class="content">
          <div class="workspace">
            <div class="leaf main-leaf">
              <div class="tabs">
                <IconButton class="sidebar-toggle" label="Collapse sidebar"><PanelLeftClose size={16} /></IconButton>
                <div class="history-buttons"><IconButton label="Back" disabled><ArrowLeft size={16} /></IconButton><IconButton label="Forward" disabled><ArrowRight size={16} /></IconButton></div>
                <div class="tab-list"><div class="tab-item"><span class="tab" aria-selected="true"><span class="label">Today</span></span><span class="close"><X size={16} /></span></div></div>
                <IconButton label="New tab"><Plus size={16} /></IconButton>
                <span class="spacer" />
                <IconButton class="full-toggle" label="Full screen"><Maximize2 size={16} /></IconButton>
              </div>
              <div class="leaf-body">
                <div class="main">
                  <div class="page">
                    <TimelineScreen store={store} nav={NOOP_NAV} at={now()} best={props.day.best_hours} actions={timelineActions} />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </main>
        <Show when={!narrow()} fallback={<BottomNav route="today" trayOpen={false} onCapture={() => {}} />}>
          <footer class="status"><span class="sync"><RefreshCw size={12} />Synced just now</span><span class="spacer" /><a aria-label="Settings"><Settings size={16} /></a></footer>
        </Show>
      </div>
    </div>
  );
}
