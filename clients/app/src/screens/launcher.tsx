import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, onMount, Show, Switch, type JSX } from "solid-js";
import { applyTheme, LOOK_KEYS } from "../theme";
import { onDisplayChange } from "../eink";
import { Circle, FileText, Folder, Link, NotebookPen, Repeat, Search, Settings, Timer } from "lucide-solid";
import "../styles/launcher.css";
import type { Store } from "../store";
import type { Page, Project, Routine, Task } from "../types";
import { useStore } from "../solid";
import { attempt } from "../notify";
import { noteTitle } from "../format";
import { todayOf } from "../needs";
import { Button } from "../ui/button";
import { addText } from "../ui/composer";
import { PaletteSearch, dayWords, taskDetail, type Icon, type PaletteItem } from "./palette";
import { DayTray } from "./today_tray";
import { NAV } from "./nav";
import { confirm } from "./confirm";
import { TASKS_PLAIN } from "../convert";
import type { LauncherNav, LauncherTarget } from "./launcher_target";

// The launcher is a second window of the desktop app (src-tauri/src/launcher.rs)
// with its own store over the same storage as the main window. What it
// opens is shown in the main window; it only searches and writes.

export type LauncherTab = "search" | "write";

export interface LauncherBridge {
  // Hides the launcher and opens `target` in the main window.
  open(target: LauncherTarget): void;
  hide(): void;
  // The clipboard's text when it is one web link, else null.
  clipboardUrl(): Promise<string | null>;
  // Calls `shown` each time the hidden launcher is shown again, with the
  // tab it was asked to open on. Answers a function that stops it.
  onShow(shown: (tab: LauncherTab | null) => void): () => void;
  // Calls `asked` when `aquamarine --capture` or its key is used while the
  // launcher is open. Answers a function that stops it.
  onCapture(asked: () => void): () => void;
}

// How long "Saved · Open" shows before the launcher hides.
export const SAVED_MS = 3000;

// Kept per workspace once the person chose to save a link as a plain task
// where notes are encrypted, so it is asked once in each.
const LINK_NOTICE = "aquamarine.launcher-link-notice";

async function plainTaskAccepted(store: Store) {
  const seen = `${LINK_NOTICE}:${store.accountId ?? ""}`;
  if (localStorage.getItem(seen)) return true;
  // Unknown counts as encrypted, as in convert.ts.
  if (!(await store.api.sealing?.encrypts("pages").catch(() => true))) return true;
  const ok = await confirm("Save link as a task?", { body: TASKS_PLAIN, action: "Save anyway" });
  if (ok) localStorage.setItem(seen, "1");
  return ok;
}

// The tab a new launcher window opens on, from its address.
export const launcherTab = (hash: string): LauncherTab => (hash.startsWith("#/launcher/write") ? "write" : "search");

export function tauriBridge(): LauncherBridge {
  const call = <T,>(cmd: string, args?: Record<string, unknown>) => import("@tauri-apps/api/core").then(({ invoke }) => invoke<T>(cmd, args));
  let listening = 0;
  const on = <T,>(event: string, heard: (payload: T) => void) => {
    let stop: (() => void) | null = null;
    let stopped = false;
    void import("@tauri-apps/api/event").then(async ({ emit, listen }) => {
      const un = await listen<T>(event, (e) => heard(e.payload));
      if (stopped) un();
      else stop = un;
      // The app then sends what it was asked for while the page loaded.
      if (++listening === 2) await emit("launcher-ready");
    }).catch(() => {});
    return () => { stopped = true; stop?.(); };
  };
  return {
    open: (target) => void call("launcher_open", { target }).catch(() => {}),
    hide: () => void call("launcher_hide").catch(() => {}),
    clipboardUrl: () => call<string | null>("launcher_clipboard_url").catch(() => null),
    onShow: (shown) => on("launcher-show", shown),
    onCapture: (asked) => on("launcher-capture", asked)
  };
}

function forwardingNav(bridge: LauncherBridge): LauncherNav {
  return {
    go: (path) => bridge.open({ go: path }),
    page: (id) => bridge.open({ page: id }),
    task: (id) => bridge.open({ task: id }),
    routine: (id) => bridge.open({ routine: id }),
    open: (path, extra) => bridge.open({ open: path, extra }),
    daily: () => bridge.open({ daily: true })
  };
}

// The palette's places and records. Actions that change the app (themes,
// sign out, new records) stay in the main window's palette.
export function launcherCommands(store: Store, nav: LauncherNav): PaletteItem[] {
  const go = (label: string, glyph: Icon, path: string): PaletteItem => ({ label, kind: "Go", glyph, run: () => nav.go(path) });
  return [
    ...NAV.map(([key, label, glyph]) => go(label, glyph, key)),
    go("Notes", FileText, "pages"),
    go("Focus", Timer, "focus"),
    { ...go("Settings", Settings, "settings"), suggested: 2 },
    go("Search", Search, "search"),
    { label: "Daily note", kind: "Go", glyph: NotebookPen, aliases: ["journal", "today's note"], suggested: 1, run: () => nav.daily() },
    ...(store.pageList as Page[]).map((p) => ({ label: noteTitle(p), aliases: [p.title, ...dayWords(p.title)], kind: "Note", glyph: p.icon || FileText, run: () => nav.page(p.id) })),
    ...(store.projectList as Project[]).map((p) => ({ label: p.name, kind: "Project", glyph: Folder, run: () => nav.open("tasks/list", { filter: { project_id: p.id } }) })),
    ...(store.routineList as Routine[]).map((r) => ({ label: r.name, kind: "Routine", glyph: r.icon || Repeat, run: () => nav.routine(r.id) })),
    ...(store.openTasks as Task[]).map((t) => ({ label: t.title, aliases: dayWords(t.due_on), kind: "Task", detail: () => taskDetail(store, t), glyph: Circle, run: () => nav.task(t.id) }))
  ];
}

// Keeps the write box's unsent text in `drafts` when the box goes, and puts
// it back in the next one for the same person and workspace. `person` is null
// until the person is known, and again once they are signed out.
// `beforeSend` hears each click, key press, paste and drop before the box does.
function KeepDraft(props: { drafts: Map<string, string>; person: string | null; workspace: string; beforeSend: (e: Event) => void; children: JSX.Element }) {
  let within!: HTMLDivElement;
  let owner: string | null = null;
  const { drafts, workspace } = props;
  const box = () => within.querySelector<HTMLTextAreaElement>(".today-tray > .composer textarea");
  createEffect(() => {
    if (!props.person || owner) return;
    owner = `${props.person} ${workspace}`;
    const text = drafts.get(owner), input = box();
    if (text && input) addText(input, text);
  });
  // Read as the box goes: a send empties it without an input event.
  onCleanup(() => {
    const input = box();
    if (owner && input) drafts.set(owner, input.value);
  });
  onMount(() => { for (const type of ["keydown", "click", "paste", "drop"]) within.addEventListener(type, props.beforeSend, true); });
  return <div ref={within} style={{ display: "contents" }}>{props.children}</div>;
}

export function Launcher(props: { store: Store; bridge: LauncherBridge; tab?: LauncherTab | undefined }) {
  const store = useStore(props.store);
  const nav = forwardingNav(props.bridge);
  // As in App: the theme sheets are rewritten only when the look changes.
  const [display, setDisplay] = createSignal(0);
  onCleanup(onDisplayChange(() => setDisplay((n) => n + 1)));
  const look = createMemo(() => JSON.stringify([...LOOK_KEYS.map((k) => store().preferences[k]), store().preferences.theme_tokens, store().preferences.theme_style, store().preferences.custom_css, display()]));
  createEffect(on(look, () => applyTheme(document, props.store.preferences)));
  const [tab, setTab] = createSignal<LauncherTab>(props.tab ?? "search");
  // The tab the person last picked, for a show that asks for none. Being
  // opened on Write doesn't change it, so the search key still opens Search.
  let picked: LauncherTab = "search";
  const pick = (id: LauncherTab) => { picked = id; setTab(id); };
  // Bumped on each show, so the search field starts empty again and the
  // write box takes focus.
  const [shown, setShown] = createSignal(0);
  const drafts = new Map<string, string>();
  // A session that ended on its own keeps them for the same person.
  createEffect(() => { if (store().signedOut) drafts.clear(); });
  const [clip, setClip] = createSignal<string | null>(null);
  const [saved, setSaved] = createSignal<LauncherTarget | null>(null);
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  // Bumped when the hide after a save is called off, so a reply that ends
  // after the person went on starts no hide.
  let hideTurn = 0;
  const stayOpen = () => { hideTurn++; clearTimeout(hideTimer); hideTimer = undefined; };

  const readClipboard = () => void props.bridge.clipboardUrl().then(setClip, () => setClip(null));
  // The main window may have switched workspace since this one loaded. Until
  // this one has too, the write box already holds the next one's draft.
  const [following, setFollowing] = createSignal<string | null>(null);
  const followWorkspace = () => {
    const current = props.store.read("account");
    if (!current || !props.store.accountId || current === props.store.accountId || current === following()) return;
    setFollowing(current);
    void props.store.switchWorkspace(current).finally(() => { if (following() === current) setFollowing(null); });
  };
  // What is sent before then would go to the workspace being left.
  // The write box also sends files as they are pasted or dropped.
  const sends = (e: Event) => {
    if (e.type === "paste") return !!(e as ClipboardEvent).clipboardData?.files.length;
    if (e.type === "drop") return !!(e as DragEvent).dataTransfer?.types.includes("Files");
    if ((e.target as Element).closest('[aria-label="Close"]')) return false;
    return e.type === "click" || ((e as KeyboardEvent).key === "Enter" && !(e as KeyboardEvent).shiftKey);
  };
  const holdSend = (e: Event) => { if (following() && sends(e)) { e.preventDefault(); e.stopPropagation(); } };
  function onShow(next: LauncherTab | null) {
    stayOpen();
    setSaved(null);
    setTab(next ?? picked);
    followWorkspace();
    setShown((n) => n + 1);
    readClipboard();
  }
  function onCapture() {
    if (tab() === "write") { props.bridge.hide(); return; }
    stayOpen();
    setTab("write");
  }
  // Says "Saved", then hides once `settled` has (the AI's reply to the
  // words has ended) and SAVED_MS more have passed. Without the AI, or
  // offline, there is no reply to wait for.
  function done(target: LauncherTarget, settled: Promise<unknown> = Promise.resolve()) {
    setSaved(target);
    stayOpen();
    const turn = hideTurn;
    void settled.catch(() => {}).then(() => {
      if (turn !== hideTurn) return;
      hideTimer = setTimeout(() => { hideTimer = undefined; setSaved(null); props.bridge.hide(); }, SAVED_MS);
    });
  }
  async function saveLink(url: string) {
    if (!(await plainTaskAccepted(props.store))) return;
    setClip(null);
    const task = await props.store.createTask({ title: url });
    done({ task: task.id });
  }
  const openSaved = () => {
    const target = saved();
    stayOpen();
    setSaved(null);
    if (!target) return;
    props.bridge.open("task" in target ? { task: props.store.serverId(target.task) } : target);
  };

  function keydown(e: KeyboardEvent) {
    if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); props.bridge.hide(); return; }
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && !e.shiftKey && (e.key === "1" || e.key === "2")) {
      e.preventDefault();
      pick(e.key === "1" ? "search" : "write");
    }
  }
  onMount(() => {
    // Read once: each read of the prop makes a new bridge, and one bridge has
    // to hear both listeners start.
    const bridge = props.bridge;
    const stops = [bridge.onShow(onShow), bridge.onCapture(onCapture)];
    addEventListener("keydown", keydown);
    // Typing or clicking keeps the launcher open after a save. Caught on the
    // way down, so the Enter that sends is seen before the save starts the wait.
    addEventListener("keydown", stayOpen, true);
    addEventListener("pointerdown", stayOpen, true);
    readClipboard();
    onCleanup(() => {
      for (const stop of stops) stop();
      stayOpen();
      removeEventListener("keydown", keydown);
      removeEventListener("keydown", stayOpen, true);
      removeEventListener("pointerdown", stayOpen, true);
    });
  });

  const today = () => todayOf(store());
  const ready = () => store().signedIn && store().hasWorkspace;
  const tabs: [LauncherTab, string][] = [["search", "Search"], ["write", "Write"]];

  return (
    <main class="launcher">
      <Show when={ready()} fallback={
        <div class="launcher-gate">
          <p>Sign in to Aquamarine to search and write here.</p>
          <Button onClick={() => props.bridge.open({ go: "today" })}>Open Aquamarine</Button>
        </div>
      }>
        <div class="launcher-tabs" role="tablist" aria-label="Launcher">
          <For each={tabs}>{([id, label]) => (
            <button type="button" role="tab" id={`launcher-tab-${id}`} aria-controls="launcher-panel" aria-selected={tab() === id} onClick={() => pick(id)}>{label}</button>
          )}</For>
        </div>
        <section class="launcher-panel" id="launcher-panel" role="tabpanel" aria-labelledby={`launcher-tab-${tab()}`}>
          <Switch>
            <Match when={tab() === "search"}>
              <Show when={shown() + 1} keyed>
                <div class="palette launcher-search">
                  <PaletteSearch store={props.store} nav={nav} commands={() => (store(), launcherCommands(props.store, nav))} onClose={() => {}} />
                </div>
              </Show>
            </Match>
            <Match when={store().keychainLocked}>
              <div class="launcher-gate">
                <p>Unlock Aquamarine to write.</p>
                <Button onClick={() => props.bridge.open({ go: "today" })}>Open Aquamarine</Button>
              </div>
            </Match>
            <Match when={tab() === "write"}>
              <Show when={`${shown()} ${store().accountId ?? ""}`} keyed>
                <KeepDraft drafts={drafts} person={store().personId()} workspace={following() ?? props.store.accountId ?? ""} beforeSend={holdSend}>
                  <DayTray store={props.store} nav={nav} date={today()} offset={0} docked
                    onClose={() => props.bridge.hide()} onSent={(settled) => done({ daily: true }, props.store.aiEnabled && !props.store.offline ? settled : undefined)}
                    onMade={(made) => done(made.kind === "task" && made.ids.length === 1 ? { task: made.ids[0] } : made.kind === "event" ? { go: "calendar" } : { go: "today" })}>
                    <Show when={clip()}>{(url) => (
                      <button type="button" class="launcher-clip" onClick={() => void attempt(() => saveLink(url()))}>
                        <Link size={14} aria-hidden="true" />Save link from clipboard<span class="muted">{url()}</span>
                      </button>
                    )}</Show>
                  </DayTray>
                </KeepDraft>
              </Show>
            </Match>
          </Switch>
        </section>
        <Show when={saved()}>
          <p class="launcher-status" role="status">
            Saved · <Button variant="link" size="sm" onClick={openSaved}>Open</Button>
          </p>
        </Show>
      </Show>
    </main>
  );
}
