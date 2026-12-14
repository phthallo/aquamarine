import { createEffect, createResource, createSignal, For, Show, Switch, Match, on, onCleanup, onMount } from "solid-js";
import { ChevronLeft, ChevronRight } from "lucide-solid";
import { mountScreen, useStore } from "../solid";
import { useTileSize } from "~/ui/responsive";
import { NARROW } from "./workspace";
import type { Store } from "../store";
import type { Screen } from "./shell";
import { Button } from "~/ui/button";
import { attempt } from "../notify";
import { fmtRelative } from "../format";
import { newWorkspace } from "./gate";
import { confirm, confirmLeave, withUnopenedKeys } from "./confirm";
import { shortList } from "./takedown";
import { ApiError } from "../api";
import { hostFor } from "../extensions/host";
import { Row, SwitchRow } from "./settings/row";
import { inTauri } from "../platform";
import { TOKENS } from "../theme";
import { ManagersOnly, Pref, PrefRow } from "./settings/prefs";
import { Members } from "./settings/members";
import { Devices, McpAccess } from "./settings/devices";
import { Runners } from "./settings/runners";
import { AccountKey } from "./settings/account_key";
import { CollectionEncryption } from "./settings/collection_encryption";
import { Passkeys } from "./settings/passkeys";
import { Webhooks } from "./settings/webhooks";
import { Export } from "./settings/export";
import { Import } from "./settings/import";
import { AskKey } from "./settings/ask_key";
import { AiSettingsPanel, DecisionModelPanel, ModelsPanel, type ModelsPart } from "./settings/ai";
import { AiHistory } from "./settings/ai_history";
import { Tags } from "./settings/tags";
import { Connections } from "./settings/connections";
import { CalendarFeeds } from "./settings/calendar_feeds";
import { ExtensionSources, Extensions } from "./settings/extensions";
import { ThemeEditor } from "./settings/theme";
import { Domains } from "./settings/domains";
import { About, Diagnostics } from "./settings/about";
import { LauncherKey } from "./settings/shortcuts";
import { NOTICE_ACTIONS, type FolderNotice } from "../vault";
import { storageSize } from "../attachments";
import { DeleteAccount } from "./settings/delete_account";
import { Progress } from "~/ui/progress";

export const SETTINGS_GROUPS = [
  { name: "You", tabs: ["General", "Appearance", "Workday"] },
  { name: "AI", tabs: ["Behaviour", "Models and tools", "History"] },
  { name: "Workspace", tabs: ["Members and folder", "Tags", "Integrations", "Extensions", "Data"] },
  { name: "Account", tabs: ["Sign-in and devices", "Encryption", "About"] }
] as const;
export type SettingsTab = (typeof SETTINGS_GROUPS)[number]["tabs"][number];
export const SETTINGS_TABS: readonly SettingsTab[] = SETTINGS_GROUPS.flatMap((g) => g.tabs);
// The tab's name in a route and in an element id.
export const settingsTabSlug = (tab: string) => tab.toLowerCase().replace(/ /g, "-");
// Only the desktop app has a workspace folder.
const tabLabel = (tab: SettingsTab) => (tab === "Members and folder" && !inTauri() ? "Members" : tab);

// Panels too long or busy for one page open from a row on their tab, as a
// page of their own. The id is the last part of `settings/<tab>/<id>`.
const CSS_VARIABLES = [...TOKENS.map((t) => `--${t.key}`), "--font"].join(", ");

export const SUBPAGES: Partial<Record<SettingsTab, readonly { id: string; label: string }[]>> = {
  Appearance: [{ id: "colours", label: "Colours and shape" }, { id: "saved-themes", label: "Saved themes" }, { id: "custom-css", label: "Custom CSS" }],
  "Models and tools": [
    { id: "models", label: "Models" }, { id: "decision-model", label: "Decision model" }, { id: "workflows", label: "Workflows" },
    { id: "web-search", label: "Web search" }, { id: "mcp-servers", label: "MCP servers" }, { id: "search-answers", label: "Search answers" }
  ],
  "Sign-in and devices": [{ id: "mcp-clients", label: "MCP clients" }],
  About: [{ id: "webhooks", label: "Webhooks" }, { id: "diagnostics", label: "Diagnostics" }]
};

// Module-level so the chosen tab survives leaving and reopening Settings.
const [tab, setTabOnly] = createSignal<SettingsTab>("General");
const [sub, setSub] = createSignal<string | null>(null);
const setTab = (name: SettingsTab) => {
  setTabOnly(name);
  setSub(null);
};
const subLabel = () => SUBPAGES[tab()]?.find((s) => s.id === sub())?.label;
// In the main view the address follows the section and subpage shown, so
// it can be linked to, reloaded and gone back to. The shell then shows the
// new address in place (settingsScreen's `show`).
function followRoute(from: Element | null | undefined) {
  if (!from?.closest(".main-leaf")) return;
  const path = `/settings/${settingsTabSlug(tab())}${sub() ? `/${sub()}` : ""}`;
  if (location.hash !== `#${path}`) location.hash = path;
}
// Focus goes to the way back when a subpage opens, and to the row that
// opened it when it closes. Several Settings panes share the open subpage,
// so each looks only inside the pane `from` is in.
function openSub(id: string, from: Element) {
  const pane = from.closest(".page.settings");
  setSub(id);
  followRoute(pane);
  focusOnceShown(() => pane?.querySelector<HTMLElement>(".settings-crumb, .settings-back") ?? undefined);
}
function closeSub(from: Element) {
  const pane = from.closest(".page.settings");
  const id = sub();
  setSub(null);
  followRoute(pane);
  focusOnceShown(() => pane?.querySelector<HTMLElement>(`[data-subpage="${id}"]`) ?? undefined);
}

// The rows that open this tab's subpages.
function SubpageLinks(props: { title?: string }) {
  return (
    <div class="group">
      <Show when={props.title}><h2>{props.title}</h2></Show>
      <For each={SUBPAGES[tab()] || []}>{(page) => (
        <button type="button" class="row subpage-link" data-subpage={page.id} onClick={(e) => openSub(page.id, e.currentTarget)}>
          <span class="label">{page.label}</span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      )}</For>
    </div>
  );
}
// The section opened from the section list, whose row takes focus when the
// list shows again.
let returnTo: SettingsTab | null = null;

// Screens render detached and the shell attaches them afterwards.
function focusOnceShown(el: () => HTMLElement | undefined) {
  requestAnimationFrame(() => {
    const node = el();
    if (node?.isConnected) node.focus();
  });
}

export async function confirmSignOut(store: Store) {
  const ok = store.pending ? await confirmLeave(store, "Sign out") : await confirm("Sign out of this device?", { action: "Sign out", danger: true });
  if (ok) store.signOut();
}

function General(props: { store: Store }) {
  const store = useStore(props.store);
  return (
    <div class="group">
      <PrefRow store={props.store} name="start_page" />
      <PrefRow store={props.store} name="task_view" />
      <ManagersOnly store={props.store}>
        <PrefRow store={props.store} name="timezone" label="Time zone" />
        <Row label="Formats" for="pref-time_format">
          <div class="row">
            <Pref store={props.store} name="time_format" label="Clock" />
            <Pref store={props.store} name="date_format" label="Dates" />
          </div>
        </Row>
        <PrefRow store={props.store} name="week_start" />
      </ManagersOnly>
      <Row label="Double-click opens in a new tab" for="pref-double_click_new_tab" hint="A single click then waits a moment before it opens.">
        <div class="row">
          <Show when={store().preferences.double_click_new_tab === true}>
            <Pref store={props.store} name="double_click_ms" label="Double-click speed" />
          </Show>
          <Pref store={props.store} name="double_click_new_tab" />
        </div>
      </Row>
      <StartOnLogin />
      <LauncherKey />
    </div>
  );
}

// The desktop app only. A debug build registers no autostart, so the row
// stays hidden there.
function StartOnLogin() {
  const [on, setOn] = createSignal<boolean | null>(null);
  const autostart = () => import("@tauri-apps/plugin-autostart");
  onMount(() => {
    if (inTauri()) autostart().then((m) => m.isEnabled()).then(setOn, () => {});
  });
  const set = (value: boolean) => attempt(async () => {
    const m = await autostart();
    await (value ? m.enable() : m.disable());
    setOn(value);
  });
  return (
    <Show when={on() !== null}>
      <SwitchRow label="Start when you log in" hint="Opens in the tray, so workflows run while the window is closed." checked={on()!} onChange={set} />
    </Show>
  );
}

function Workday(props: { store: Store }) {
  return (
    <div class="group">
      <ManagersOnly store={props.store}>
        <Row label="Hours" for="pref-work_start">
          <div class="row">
            <Pref store={props.store} name="work_start" label="Start" />
            <span class="muted">to</span>
            <Pref store={props.store} name="work_end" label="End" />
          </div>
        </Row>
        <PrefRow store={props.store} name="work_days" />
        <PrefRow store={props.store} name="focus_minutes" label="Focus length" />
        <PrefRow store={props.store} name="default_task_minutes" />
      </ManagersOnly>
    </div>
  );
}

function Email(props: { store: Store }) {
  return (
    <div class="group">
      <h2>Email</h2>
      <PrefRow store={props.store} name="daily_report_email" label="Today's summary at the end of the workday" />
      <PrefRow store={props.store} name="weekly_report_email" label="Weekly report on Sunday" />
    </div>
  );
}

// Answers on the Search page are a workspace setting on a key the workspace
// shares, so they cannot run on a member's own models.
function SearchAnswers(props: { store: Store }) {
  const store = useStore(props.store);
  return (
    <div class="group">
      <p class="group-hint">A workspace setting for every member, on an Anthropic key the workspace shares. Your models under "Models" are only yours.</p>
      <ManagersOnly store={props.store}>
        <PrefRow store={props.store} name="ai_enabled" label="Answer questions typed on the Search page" />
        <Show when={store().preferences.ai_enabled}>
          <PrefRow store={props.store} name="ai_model" label="Model" />
        </Show>
        <AskKey store={props.store} />
      </ManagersOnly>
    </div>
  );
}

function Workspace(props: { store: Store }) {
  const store = useStore(props.store);
  const vault = () => store().vault;
  const vaultStatus = () => {
    const v = vault();
    return v.error || v.notice || (v.busy ? "Saving to folder" : v.mirroredAt ? `Saved to folder ${fmtRelative(v.mirroredAt.toISOString())}` : "Not saved to the folder yet");
  };
  // The old folder keeps its files; the workspace mirrors into the new one.
  async function chooseVault() {
    const path = await vault().fs.pickFolder("Move the workspace to another folder");
    if (path) await attempt(() => vault().open(path));
  }
  const [members] = createResource(() => !store().offline, () => props.store.api.members().catch(() => null));
  const owner = () => members()?.members.some((m) => m.you && m.role === "owner") ?? false;
  async function leave() {
    const name = store().workspaceName || "this workspace";
    if (!(await confirm(`Leave ${name}?`, { body: "You lose access to its notes, tasks and calendar. What you added stays.", action: "Leave", danger: true }))) return;
    await attempt(() => withUnopenedKeys(`Leave ${name}?`, "Leave anyway", (go) => props.store.leaveMembership(go)));
  }
  async function deleteWorkspace() {
    const offline = (urls: string[]) =>
      `${urls.length === 1 ? "1 published page goes" : `${urls.length} published pages go`} offline permanently: ${shortList(urls)}.`;
    const shown = [...store().pages.values()].filter((p) => p.publication?.live).map((p) => store().publicUrl(p.publication!));
    const title = `Delete the workspace "${store().workspaceName}" and everything in it for every member?`;
    const typed = store().workspaceName?.trim() || undefined;
    if (!(await confirm(title, { body: shown.length ? offline(shown) : undefined, action: "Delete workspace", danger: true, typed }))) return;
    await attempt(async () => {
      try {
        await props.store.deleteWorkspace();
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 409)) throw e;
        // The local page list can be partial; the server names every live page.
        const urls: string[] = (e.data?.publications || []).map((p: { url: string }) => p.url);
        if (urls.some((u) => !shown.includes(u)) &&
          !(await confirm(title, { body: offline(urls), action: "Delete workspace", danger: true }))) return;
        await props.store.deleteWorkspace(true);
      }
    });
  }
  return (
    <>
      <div class="group">
        <Row label="Workspace" for={store().accounts.length > 1 ? "switch-workspace" : undefined}>
          <div class="row">
            <Show when={store().accounts.length > 1} fallback={<span>{store().workspaceName}</span>}>
              <select id="switch-workspace" onChange={async (e) => {
                const select = e.currentTarget;
                if (await confirmLeave(props.store, "Switch")) props.store.switchWorkspace(select.value);
                else select.value = props.store.accountId ?? "";
              }}>
                <For each={store().accounts}>{(a) => <option value={a.id} selected={a.id === store().accountId}>{a.name}</option>}</For>
              </select>
            </Show>
            <Button size="sm" variant="outline" onClick={() => newWorkspace(props.store)}>New workspace</Button>
          </div>
        </Row>
        <Show when={vault()?.skipped && !vault().enabled}>
          <Row label="Folder" hint={`None: notes are kept only on the Aquamarine server at ${store().server}, with no copy as files on this phone.`}>
            <Button size="sm" variant="outline" onClick={chooseVault}>Choose folder</Button>
          </Row>
        </Show>
        <Show when={vault()?.enabled}>
          <Row label="Folder" hint={vaultStatus()}>
            <div class="row">
              <span class="folder-path" title={vault().path}>{vault().displayPath(vault().path)}</span>
              <Button size="sm" variant="outline" onClick={() => attempt(() => vault().fs.openFolder(vault().path))}>Open</Button>
              <Button size="sm" variant="outline" onClick={chooseVault}>Change</Button>
              <Show when={vault().error}>
                <Button size="sm" variant="outline" onClick={() => vault().run()} disabled={vault().busy}>Try again</Button>
              </Show>
            </div>
          </Row>
          <Show when={vault().notices.length}>
            <ul class="folder-notices" aria-label="Workspace folder">
              <For each={vault().notices as FolderNotice[]}>{(n) => (
                <li>
                  <span>{n.text}</span>
                  <Show when={NOTICE_ACTIONS[n.kind]}>
                    {(label) => <Button size="sm" variant="outline" onClick={() => attempt(() => vault().act(n.kind))} disabled={vault().busy}>{label()}</Button>}
                  </Show>
                  <Button size="sm" variant="ghost" onClick={() => attempt(() => vault().dismiss(n.kind))}>Dismiss</Button>
                </li>
              )}</For>
            </ul>
          </Show>
        </Show>
        <Show when={members()?.files}>{(files) => (
          <Row label="Files">
            <div class="storage-use">
              <span>{storageSize(files().used)} of {storageSize(files().limit)} used</span>
              <Show when={files().used > files().limit * 0.8}><Progress value={files().used} max={files().limit} label="Files used" tone="warn" /></Show>
            </div>
          </Row>
        )}</Show>
      </div>
      <Members store={props.store} />
      <Domains store={props.store} />
      <Show when={owner()}>
        <div class="group">
          <Row label="Delete this workspace" hint="Its tasks and notes are deleted and every member loses access.">
            <Button size="sm" variant="outline" class="text-[color:var(--danger)] hover:text-[color:var(--danger)]" onClick={deleteWorkspace}>Delete workspace</Button>
          </Row>
        </div>
      </Show>
      {/* Only once the list says the person is a member other than the owner. */}
      <Show when={members()?.members.some((m) => m.you && m.role !== "owner")}>
        <div class="group">
          <Button size="sm" variant="danger-quiet" class="-ml-(--btn-pad-sm)" onClick={leave}>Leave {store().workspaceName || "this workspace"}</Button>
        </div>
      </Show>
    </>
  );
}

function Encryption(props: { store: Store }) {
  const store = useStore(props.store);
  const states = () => (store(), hostFor(props.store)?.states() || []);
  // Workflows the server holds key copies for, shown on each collection's
  // row to every member. An older server has no such route.
  const [copies, { refetch }] = createResource(() => props.store.signedIn, () => props.store.api.workflowKeys().catch(() => []));
  return (
    <>
      <AccountKey store={props.store} copies={copies() ?? []} onCopiesChange={refetch} />
      <Show when={props.store.signedIn}>
        <div class="group"><CollectionEncryption store={props.store} states={states()} copies={copies() ?? []} onCopiesChange={refetch} /></div>
      </Show>
    </>
  );
}

// On a phone or in a compact tile: every section as a row, grouped as the
// tabs are. A row is a link to the section's route, so Back returns here.
function SectionList(props: { pick: (e: MouseEvent, name: SettingsTab) => void }) {
  const rows = new Map<SettingsTab, HTMLElement>();
  onMount(() => {
    const to = returnTo;
    returnTo = null;
    if (to) focusOnceShown(() => rows.get(to));
  });
  return (
    <nav class="settings-list" aria-label="Settings sections">
      <For each={SETTINGS_GROUPS}>{(group) => (
        <div class="settings-list-group">
          <h2 class="settings-list-heading">{group.name}</h2>
          <ul>
            <For each={group.tabs}>{(name) => (
              <li>
                <a class="settings-list-row" href={`#/settings/${settingsTabSlug(name)}`} ref={(el) => rows.set(name, el)} onClick={(e) => props.pick(e, name)}>
                  <span class="label">{tabLabel(name)}</span>
                  <ChevronRight size={18} aria-hidden="true" />
                </a>
              </li>
            )}</For>
          </ul>
        </div>
      )}</For>
    </nav>
  );
}

// `section` is true when the route names a section; otherwise the section
// list opens first where there is no room for the tabs.
export function Settings(props: { store: Store; extension?: string | undefined; workflow?: string | undefined; section?: boolean }) {
  let head!: HTMLElement;
  let backLink: HTMLAnchorElement | undefined;
  const tile = useTileSize(() => head);
  const narrowQuery = window.matchMedia?.(NARROW);
  const [narrow, setNarrow] = createSignal(!!narrowQuery?.matches);
  const onNarrow = () => setNarrow(!!narrowQuery?.matches);
  narrowQuery?.addEventListener("change", onNarrow);
  onCleanup(() => narrowQuery?.removeEventListener("change", onNarrow));
  const listed = () => narrow() || tile() === "compact";
  const [open, setOpen] = createSignal(!!props.section);
  // A section picked from the list puts focus on its back link.
  let focusBack = !!props.section && returnTo === tab();
  function backRef(el: HTMLAnchorElement) {
    backLink = el;
    if (focusBack) focusOnceShown(() => el);
    focusBack = false;
  }

  // In the main view the links change the route and the shell rebuilds
  // Settings for it. A Settings pane keeps its route, so it switches here.
  const inMain = () => !!head.closest(".main-leaf");
  function pick(e: MouseEvent, name: SettingsTab) {
    setTab(name);
    returnTo = name;
    focusBack = true;
    setOpen(true);
    if (inMain()) return;
    e.preventDefault();
  }
  function back(e: MouseEvent) {
    if (sub()) {
      e.preventDefault();
      closeSub(e.currentTarget as Element);
      return;
    }
    returnTo = tab();
    if (inMain()) return;
    e.preventDefault();
    setOpen(false);
  }
  // Escape leaves a subpage for its tab, and a section for the list.
  function escapeKey(e: KeyboardEvent, leave: () => void) {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable]")) return;
    e.preventDefault();
    leave();
  }
  // A new section or subpage opens at its top, not at the last one's scroll.
  createEffect(on([tab, sub], () => {
    for (let el = head?.parentElement; el; el = el.parentElement) {
      if (el.scrollTop > 0) { el.scrollTop = 0; return; }
    }
  }, { defer: true }));
  const sectionKey = (e: KeyboardEvent) => escapeKey(e, () => backLink?.click());
  const panelKey = (e: KeyboardEvent) => {
    const panel = e.currentTarget as Element;
    if (sub()) escapeKey(e, () => closeSub(panel));
  };

  function onKey(e: KeyboardEvent) {
    const i = SETTINGS_TABS.indexOf(tab());
    if (e.key === "ArrowDown" || e.key === "ArrowRight") setTab(SETTINGS_TABS[(i + 1) % SETTINGS_TABS.length]);
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") setTab(SETTINGS_TABS[(i + SETTINGS_TABS.length - 1) % SETTINGS_TABS.length]);
    else return;
    e.preventDefault();
    followRoute(e.currentTarget as HTMLElement);
    (e.currentTarget as HTMLElement).querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }
  return (
    <>
      <header ref={head} classList={{ "settings-section-head": listed() && open() }}>
        <Show when={listed() && open()} fallback={<h1>Settings</h1>}>
          <a class="settings-back" href={sub() ? `#/settings/${settingsTabSlug(tab())}` : "#/settings"} ref={backRef} onClick={back}>
            <ChevronLeft size={18} aria-hidden="true" />{sub() ? tabLabel(tab()) : "Settings"}
          </a>
          <h1>{subLabel() ?? tabLabel(tab())}</h1>
        </Show>
      </header>
      <Show when={listed()} fallback={
        <div class="settings-body">
          <div class="settings-tabs" role="tablist" aria-label="Settings sections" aria-orientation="vertical" onKeyDown={onKey}>
            <For each={SETTINGS_GROUPS}>{(group) => (
              <div class="settings-tab-group" role="presentation">
                <div class="settings-tab-heading" aria-hidden="true">{group.name}</div>
                <For each={group.tabs}>{(name) => (
                  <button
                    type="button" role="tab" id={`settings-tab-${settingsTabSlug(name)}`} aria-controls="settings-panel"
                    aria-selected={tab() === name} tabIndex={tab() === name ? 0 : -1} onClick={(e) => { setTab(name); followRoute(e.currentTarget); }}
                    ref={(el) => createEffect(() => {
                      // At narrow widths the tabs scroll sideways; keep the chosen one in view.
                      if (tab() === name) requestAnimationFrame(() => el.scrollIntoView?.({ block: "nearest", inline: "nearest" }));
                    })}
                  >{tabLabel(name)}</button>
                )}</For>
              </div>
            )}</For>
          </div>
          <div class="settings-panel" id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${settingsTabSlug(tab())}`}
            ref={(el) => el.addEventListener("keydown", panelKey)}>
            <h2 class="settings-title">
              <Show when={subLabel()} fallback={tabLabel(tab())}>{(label) => (
                <>
                  <button type="button" class="settings-crumb" onClick={(e) => closeSub(e.currentTarget)}>{tabLabel(tab())}</button>
                  <ChevronRight size={18} aria-hidden="true" class="settings-crumb-sep" />
                  <span>{label()}</span>
                </>
              )}</Show>
            </h2>
            <SectionPanel store={props.store} extension={props.extension} workflow={props.workflow} />
          </div>
        </div>
      }>
        <Show when={open()} fallback={<SectionList pick={pick} />}>
          {/* A native listener: Solid's delegated one also hears keys from menus and dialogs portalled out of the section. */}
          <div class="settings-panel" ref={(el) => el.addEventListener("keydown", sectionKey)}>
            <SectionPanel store={props.store} extension={props.extension} workflow={props.workflow} />
          </div>
        </Show>
      </Show>
    </>
  );
}

// A subpage's own content; the tab's content shows while none is open.
function SubpageBody(props: { store: Store; workflow?: string | undefined }) {
  return (
    <div class="settings-subpage">
      <Switch>
        <Match when={sub() === "colours"}><div class="group"><ThemeEditor store={props.store} part="colours" /></div></Match>
        <Match when={sub() === "saved-themes"}><div class="group"><ThemeEditor store={props.store} part="saved" /></div></Match>
        <Match when={sub() === "custom-css"}>
          <div class="group">
            <PrefRow store={props.store} name="custom_css" block label="CSS" hint={`Loads after the theme's colours. Variables: ${CSS_VARIABLES}.`} />
            <PrefRow store={props.store} name="custom_css_in_extensions" label="Apply it to extension views and widgets" hint={null} />
          </div>
        </Match>
        <Match when={sub() === "models" || sub() === "workflows" || sub() === "web-search" || sub() === "mcp-servers"}>
          <ModelsPanel store={props.store} part={sub() as ModelsPart} workflow={props.workflow} />
        </Match>
        <Match when={sub() === "search-answers"}><SearchAnswers store={props.store} /></Match>
        <Match when={sub() === "webhooks"}><ManagersOnly store={props.store}><Webhooks store={props.store} /></ManagersOnly></Match>
        <Match when={sub() === "mcp-clients"}><McpAccess store={props.store} /></Match>
        <Match when={sub() === "decision-model"}><DecisionModelPanel store={props.store} /></Match>
        <Match when={sub() === "diagnostics"}><Diagnostics store={props.store} /></Match>
      </Switch>
    </div>
  );
}

function SectionPanel(props: { store: Store; extension?: string | undefined; workflow?: string | undefined }) {
  return (
    <Show when={subLabel()} fallback={<SectionBody store={props.store} extension={props.extension} />}>
      <SubpageBody store={props.store} workflow={props.workflow} />
    </Show>
  );
}

function SectionBody(props: { store: Store; extension?: string | undefined }) {
  const store = useStore(props.store);
  return (
    <Switch>
      <Match when={tab() === "General"}><General store={props.store} /></Match>
      <Match when={tab() === "Appearance"}>
        <div class="group">
          <PrefRow store={props.store} name="font" />
          <PrefRow store={props.store} name="density" />
          <PrefRow store={props.store} name="panels" />
          <PrefRow store={props.store} name="widget_placement" />
        </div>
        <div class="group"><h2>Theme</h2><ThemeEditor store={props.store} part="presets" /></div>
        <SubpageLinks title="Customise" />
      </Match>
      <Match when={tab() === "Workday"}>
        <Workday store={props.store} />
        <Email store={props.store} />
      </Match>
      <Match when={tab() === "Behaviour"}>
        <AiSettingsPanel store={props.store} />
      </Match>
      <Match when={tab() === "Models and tools"}><SubpageLinks /></Match>
      <Match when={tab() === "History"}><AiHistory store={props.store} /></Match>
      <Match when={tab() === "Members and folder"}><Workspace store={props.store} /></Match>
      <Match when={tab() === "Tags"}><div class="group"><Tags store={props.store} /></div></Match>
      <Match when={tab() === "Integrations"}>
        <div class="group">
          <ManagersOnly store={props.store}>
            <Connections store={props.store} />
            <CalendarFeeds store={props.store} />
          </ManagersOnly>
        </div>
      </Match>
      <Match when={tab() === "Extensions"}>
        <Extensions store={props.store} focus={props.extension} />
        <ExtensionSources store={props.store} />
      </Match>
      <Match when={tab() === "Data"}>
        <div class="group">
          <Export store={props.store} />
          <Import store={props.store} />
        </div>
      </Match>
      <Match when={tab() === "Sign-in and devices"}>
        <div class="group">
          <Row label={`Signed in as ${store().userName}`}>
            <Button size="sm" variant="outline" onClick={() => confirmSignOut(props.store)}>Sign out</Button>
          </Row>
        </div>
        <Passkeys store={props.store} />
        <Devices store={props.store} />
        <Runners store={props.store} />
        <SubpageLinks />
        <DeleteAccount store={props.store} />
      </Match>
      <Match when={tab() === "Encryption"}><Encryption store={props.store} /></Match>
      <Match when={tab() === "About"}>
        <About store={props.store} />
        <SubpageLinks title="Developer" />
      </Match>
    </Switch>
  );
}

// `settings/<tab>` opens on that tab, named as settingsTabSlug names it, and
// `settings/<tab>/<subpage id>` on one of its subpages.
// `settings/extensions/<extension id>` also scrolls to that extension.
// `settings/models-and-tools?workflow=<id>` opens that workflow's runs.
export function settingsScreen(store: Store, initial?: string): Screen {
  const [path, query] = (initial || "").split("?");
  const [name, rest] = path.split("/");
  const slug = name?.toLowerCase();
  const match = slug && SETTINGS_TABS.find((t) => settingsTabSlug(t) === slug);
  const workflow = (match === "Models and tools" && new URLSearchParams(query).get("workflow")) || undefined;
  if (match) {
    setTab(match);
    const page = workflow ? "workflows" : rest?.toLowerCase();
    if (SUBPAGES[match]?.some((s) => s.id === page)) setSub(page!);
  }
  const focus = match === "Extensions" && rest ? decodeURIComponent(rest) : undefined;
  const screen = mountScreen(() => <Settings store={store} extension={focus} workflow={workflow} section={!!match} />, "page settings");
  // An address this screen set itself (followRoute) is already shown; any
  // other, such as Back, rebuilds the screen for it.
  const show = (route: string) => {
    const [, slug, page] = route.split("?")[0].split("/");
    return !route.includes("?") && settingsTabSlug(tab()) === slug?.toLowerCase() && (sub() ?? undefined) === page?.toLowerCase();
  };
  return { ...screen, show };
}
