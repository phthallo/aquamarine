import { createEffect, createResource, createSignal, For, Show, Switch, Match, on, onCleanup, onMount, type JSX } from "solid-js";
import { lazy } from "../lazy";
import { ChevronRight } from "lucide-solid";
import { mountScreen, useStore } from "../solid";
import { NARROW, TOUCH_PHONE, useMedia, useTileSize } from "~/ui/responsive";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import { BackButton } from "~/ui/back-button";
import { Button } from "~/ui/button";
import { attempt } from "../notify";
import { fmtRelative } from "../format";
import { alsoDeleted, confirm, SignOutButton, withUnopenedKeys } from "./confirm";
import { deleteWorkspace } from "./takedown";
import { hostFor } from "../extensions/hosts";
import { DangerRow, Row, SwitchRow } from "./settings/row";
import { desktopKeys, inTauri } from "../platform";
import { askForAlerts } from "../push_state";
import { DeviceNotifications } from "./settings/device_notifications";
import { TOKENS } from "../theme";
import { PreferenceControl } from "./preference_control";
import { ManagersOnly, Pref, prefField, PrefRow } from "./settings/prefs";
import { Members } from "./settings/members";
import { Devices, McpAccess } from "./settings/devices";
import { Runners } from "./settings/runners";
import { AccountKey } from "./settings/account_key";
import { CollectionEncryption } from "./settings/collection_encryption";
import { Passkeys } from "./settings/passkeys";
import { SignInMethods } from "./settings/sign_in_methods";
import { Webhooks } from "./settings/webhooks";
import { Export } from "./settings/export";
import { SampleContent } from "./settings/sample";
import { AskModel } from "./settings/ask_model";
import { AiSettingsPanel, DecisionModelPanel, ModelsPanel, type ModelsPart } from "./settings/ai";
import { AiHistory } from "./settings/ai_history";
import { Tags } from "./settings/tags";
import { IntegrationPage, Integrations } from "./settings/integrations";
import { CalendarFeeds } from "./settings/calendar_feeds";
import { ThemeEditor } from "./settings/theme";
import { EinkDisplay, EinkThemeNote } from "./settings/eink";
import { Domains } from "./settings/domains";
import { About, Diagnostics } from "./settings/about";
import { LauncherKeys } from "./settings/shortcuts";
import { KeyboardShortcuts, ResetShortcuts } from "./settings/keyboard";
import { VoiceRow } from "./settings/voice_row";
import { LinksRow } from "./settings/links_row";
import { NOTICE_ACTIONS, type FolderNotice } from "../vault";
import { storageSize } from "../attachments";
import { DeleteAccount } from "./settings/delete_account";
import { Progress } from "~/ui/progress";
import { tabForKey } from "~/ui/tab_row";

import { SETTINGS_GROUPS, SETTINGS_TABS, confirmSignOut, settingsTabSlug, type SettingsTab } from "./settings_tabs";
import "../styles/later/settings_screen.css";

const CSS_VARIABLES = [...TOKENS.map((t) => `--${t.key}`), "--font"].join(", ");
const KEYS_PAGE = "keyboard-shortcuts";

// Panels too long or busy for one page open from a row on their tab, as a
// page of their own. The id is the last part of `settings/<tab>/<id>`.
// An `unlisted` one has no row among the links; its tab opens it from elsewhere.
export const SUBPAGES: Partial<Record<SettingsTab, readonly { id: string; label: string; unlisted?: boolean }[]>> = {
  General: [{ id: KEYS_PAGE, label: "Keyboard shortcuts" }],
  Appearance: [
    { id: "colours", label: "Colours and shape" }, { id: "saved-themes", label: "Saved themes" },
    { id: "custom-css", label: "Custom CSS" }, { id: "eink", label: "E-ink display" }
  ],
  "Models and tools": [
    { id: "models", label: "Models" }, { id: "decision-model", label: "Decision model" },
    { id: "web-search", label: "Web search" }, { id: "mcp-servers", label: "MCP servers" }, { id: "search-answers", label: "Search answers" }
  ],
  // The services open from the Integrations list, by the server's keys.
  Integrations: [
    { id: "webhooks", label: "Webhooks" },
    { id: "slack", label: "Slack", unlisted: true }, { id: "google_calendar", label: "Google Calendar", unlisted: true },
    { id: "todoist", label: "Todoist", unlisted: true }, { id: "linear", label: "Linear", unlisted: true },
    { id: "notion", label: "Notion", unlisted: true }, { id: "atlassian", label: "Atlassian", unlisted: true },
    { id: "fastmail", label: "Fastmail", unlisted: true }, { id: "gmail", label: "Gmail", unlisted: true },
    { id: "github", label: "GitHub", unlisted: true }
  ],
  "Sign-in and devices": [{ id: "mcp-clients", label: "MCP clients" }],
  About: [{ id: "diagnostics", label: "Diagnostics" }]
};

// Module-level so the chosen tab survives leaving and reopening Settings.
const [tab, setTabOnly] = createSignal<SettingsTab>("General");
const [sub, setSub] = createSignal<string | null>(null);
const setTab = (name: SettingsTab) => {
  setTabOnly(name);
  setSub(null);
};
// A server newer than this app can list a service SUBPAGES doesn't name.
const subLabel = () => SUBPAGES[tab()]?.find((s) => s.id === sub())?.label
  ?? (tab() === "Integrations" ? sub()?.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : undefined);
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
      <For each={(SUBPAGES[tab()] || []).filter((p) => !p.unlisted)}>{(page) => (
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

function General(props: { store: Store }) {
  const store = useStore(props.store);
  const touchPhone = useMedia(TOUCH_PHONE);
  return (
    <div class="group">
      <PrefRow store={props.store} name="start_page" />
      <PrefRow store={props.store} name="task_view" />
      <ManagersOnly store={props.store}>
        <PrefRow store={props.store} name="timezone" label="Time zone" />
        <PrefRow store={props.store} name="time_format" />
        <PrefRow store={props.store} name="date_format" />
        <PrefRow store={props.store} name="week_start" />
        <PrefRow store={props.store} name="link_style" />
      </ManagersOnly>
      <Show when={!touchPhone()}>
        <PrefRow store={props.store} name="double_click_new_tab" />
        <Show when={store().preferences.double_click_new_tab === true}>
          <PrefRow store={props.store} name="double_click_ms" />
        </Show>
      </Show>
      <StartOnLogin />
      <LauncherKeys />
      <VoiceRow store={props.store} />
      <LinksRow store={props.store} />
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
      <SwitchRow label="Start when you log in" hint="Workflows run while the window is closed." checked={on()!} onChange={set} />
    </Show>
  );
}

// A time that is the same as the other field's is kept here until one of them
// changes, since the server refuses two equal times.
function HoursWithoutAi(props: { store: Store }) {
  const store = useStore(props.store);
  const [unsaved, setUnsaved] = createSignal<Record<string, unknown>>({});
  const at = (name: string) => unsaved()[name] ?? store().preferences[name];
  const equal = () => !!at("ai_off_start") && at("ai_off_start") === at("ai_off_end");
  const change = (name: string, value: unknown) => {
    const times = { ...unsaved(), [name]: value };
    setUnsaved(times);
    if (equal()) return;
    void attempt(() => props.store.updatePreferences(times));
    setUnsaved({});
  };
  const field = (name: string, label: string) => (
    <PreferenceControl field={prefField(name)} id={`pref-${name}`} label={label} value={at(name)} onChange={(value) => change(name, value)} />
  );
  return (
    <Row label={prefField("ai_off_start").label} for="pref-ai_off_start" detail={<span role="status">{equal() ? "Choose two different times" : ""}</span>}>
      <div class="row" role="group" aria-labelledby="pref-ai_off_start-label">
        {field("ai_off_start", "From")}
        <span class="muted">and</span>
        {field("ai_off_end", "Until")}
      </div>
    </Row>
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
      {/* Each member's own: outside the managers' fieldset. */}
      <HoursWithoutAi store={props.store} />
      <PrefRow store={props.store} name="focus_floor_hours" />
      <PrefRow store={props.store} name="ask_task_actuals" />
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

// The member's own: each member of a shared workspace sets these.
function Notifications(props: { store: Store }) {
  const store = useStore(props.store);
  const on = (name: string) => store().preferences[name] === true;
  // A browser asks for leave to notify only from a user's own change.
  const ask = (e: Event) => {
    const target = e.target as HTMLSelectElement;
    if (target.id === "pref-event_reminder" && target.value !== "off") void askForAlerts(props.store);
  };
  return (
    <div class="group" onChange={ask}>
      <h2>Notifications</h2>
      <DeviceNotifications store={props.store} />
      <PrefRow store={props.store} name="event_reminder" />
      <PrefRow store={props.store} name="quiet_hours" />
      <Show when={on("quiet_hours")}>
        <Row label="Quiet from" for="pref-quiet_start">
          <div class="row">
            <Pref store={props.store} name="quiet_start" label="From" />
            <span class="muted">to</span>
            <Pref store={props.store} name="quiet_end" label="Until" />
          </div>
        </Row>
      </Show>
      <PrefRow store={props.store} name="digest" />
      <Show when={on("digest")}>
        <PrefRow store={props.store} name="digest_at" />
      </Show>
      <PrefRow store={props.store} name="idle_minutes" />
    </div>
  );
}

function SearchAnswers(props: { store: Store }) {
  return (
    <div class="group">
      <p class="group-hint">Answers Search questions from your notes, events and tasks.</p>
      <AskModel store={props.store} />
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
    const unsendable = await props.store.unsendable(false);
    if (!(await confirm(`Leave ${name}?`, { body: `You lose access to its notes, tasks and calendar. What you added stays. ${alsoDeleted(unsendable)}`.trim(), action: "Leave", danger: true }))) return;
    await attempt(() => withUnopenedKeys(`Leave ${name}?`, "Leave anyway", (go) => props.store.leaveMembership(go, unsendable)));
  }
  return (
    <>
      <div class="group">
        <Row label="Name" for="workspace-name" hint={store().manager ? undefined : "Only owners and admins can rename it."}>
          <input type="text" id="workspace-name" maxLength={100} value={store().workspaceName} disabled={!store().manager || store().offline}
            onChange={(e) => {
              const input = e.currentTarget;
              const name = input.value.trim();
              if (!name || name === store().workspaceName) { input.value = store().workspaceName; return; }
              void attempt(() => props.store.renameWorkspace(name)).then((ok) => { if (!ok) input.value = store().workspaceName; });
            }} />
        </Row>
        <Show when={vault()?.skipped && !vault().enabled}>
          <Row label="Folder" hint="None: notes stay only on the server.">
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
        <DangerRow label="Delete workspace" onClick={() => deleteWorkspace(props.store)} />
      </Show>
      {/* Only once the list says the person is a member other than the owner. */}
      <Show when={members()?.members.some((m) => m.you && m.role !== "owner")}>
        <DangerRow label={`Leave ${store().workspaceName || "this workspace"}`} onClick={leave} />
      </Show>
    </>
  );
}

function Encryption(props: { store: Store }) {
  const store = useStore(props.store);
  const states = () => (store(), hostFor(props.store)?.encryptable() || []);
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
          <h2 class="settings-list-heading group-label">{group.name}</h2>
          <ul>
            <For each={group.tabs}>{(name) => (
              <li>
                <a class="settings-list-row" href={`#/settings/${settingsTabSlug(name)}`} ref={(el) => rows.set(name, el)} onClick={(e) => props.pick(e, name)}>
                  <span class="label">{name}</span>
                  <ChevronRight size={16} aria-hidden="true" />
                </a>
              </li>
            )}</For>
          </ul>
        </div>
      )}</For>
    </nav>
  );
}

// The biggest sections load apart from the rest of Settings, and all start
// loading when Settings opens, so a section picked later shows at once.
const Extensions = lazy(() => import("./settings/extensions").then((m) => ({ default: m.Extensions })));
const ExtensionSources = lazy(() => import("./settings/extensions").then((m) => ({ default: m.ExtensionSources })));
const Import = lazy(() => import("./settings/import").then((m) => ({ default: m.Import })));
const ActivitySetting = lazy(() => import("../activity_log_view").then((m) => ({ default: m.ActivitySetting })));

// `section` is true when the route names a section; otherwise the section
// list opens first where there is no room for the tabs.
export function Settings(props: { store: Store; extension?: string | undefined; section?: boolean; run?: string | undefined; nav?: Nav | undefined }) {
  onMount(() => { for (const section of [Extensions, ExtensionSources, Import]) void section.preload(); });
  let head!: HTMLElement;
  let backButton: HTMLButtonElement | undefined;
  const tile = useTileSize(() => head);
  const narrowQuery = window.matchMedia?.(NARROW);
  const [narrow, setNarrow] = createSignal(!!narrowQuery?.matches);
  const onNarrow = () => setNarrow(!!narrowQuery?.matches);
  narrowQuery?.addEventListener("change", onNarrow);
  onCleanup(() => narrowQuery?.removeEventListener("change", onNarrow));
  const listed = () => narrow() || tile() === "compact";
  const [open, setOpen] = createSignal(!!props.section);
  // A section picked from the list puts focus on its back button.
  let focusBack = !!props.section && returnTo === tab();
  function backRef(el: HTMLButtonElement) {
    backButton = el;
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
    if (sub()) return closeSub(e.currentTarget as Element);
    returnTo = tab();
    if (inMain()) location.hash = "#/settings";
    else setOpen(false);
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
  const sectionKey = (e: KeyboardEvent) => escapeKey(e, () => backButton?.click());
  const panelKey = (e: KeyboardEvent) => {
    const panel = e.currentTarget as Element;
    if (sub()) escapeKey(e, () => closeSub(panel));
  };

  function onKey(e: KeyboardEvent) {
    const to = tabForKey(e, e.currentTarget as Element) as HTMLElement | null;
    if (!to) return;
    e.preventDefault();
    to.click();
    to.focus();
  }
  // A subpage's title, with the action that applies to all of it.
  const titleRow = (title: () => JSX.Element) => (
    <Show when={sub() === KEYS_PAGE} fallback={title()}><div class="settings-title-row">{title()}<ResetShortcuts store={props.store} /></div></Show>
  );
  return (
    <>
      <header ref={head} classList={{ "settings-section-head": listed() && open(), "repeats-bar": !(listed() && open()) }}>
        <Show when={listed() && open()} fallback={<h1>Settings</h1>}>
          <BackButton class="settings-back" title={`Back to ${sub() ? tab() : "Settings"}`} ref={backRef} onClick={back} />
          {titleRow(() => <h1>{subLabel() ?? tab()}</h1>)}
        </Show>
      </header>
      <Show when={listed()} fallback={
        <div class="settings-body">
          <div class="settings-tabs" role="tablist" aria-label="Settings sections" aria-orientation="vertical" onKeyDown={onKey}>
            <For each={SETTINGS_GROUPS}>{(group) => (
              <div class="settings-tab-group" role="presentation">
                <div class="settings-tab-heading group-label" aria-hidden="true">{group.name}</div>
                <For each={group.tabs}>{(name) => (
                  <button
                    type="button" role="tab" data-bold={name} id={`settings-tab-${settingsTabSlug(name)}`} aria-controls="settings-panel"
                    aria-selected={tab() === name} tabIndex={tab() === name ? 0 : -1} onClick={(e) => { setTab(name); followRoute(e.currentTarget); }}
                  >{name}</button>
                )}</For>
              </div>
            )}</For>
          </div>
          <div class="settings-panel" id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${settingsTabSlug(tab())}`}
            ref={(el) => el.addEventListener("keydown", panelKey)}>
            {titleRow(() => <h2 class="settings-title">
              <Show when={subLabel()} fallback={tab()}>{(label) => (
                <>
                  <button type="button" class="settings-crumb" onClick={(e) => closeSub(e.currentTarget)}>{tab()}</button>
                  <ChevronRight size={16} aria-hidden="true" class="settings-crumb-sep" />
                  <span>{label()}</span>
                </>
              )}</Show>
            </h2>)}
            <SectionPanel store={props.store} extension={props.extension} run={props.run} nav={props.nav} />
          </div>
        </div>
      }>
        <Show when={open()} fallback={<SectionList pick={pick} />}>
          {/* A native listener: Solid's delegated one also hears keys from menus and dialogs portalled out of the section. */}
          <div class="settings-panel" ref={(el) => el.addEventListener("keydown", sectionKey)}>
            <SectionPanel store={props.store} extension={props.extension} run={props.run} nav={props.nav} />
          </div>
        </Show>
      </Show>
    </>
  );
}

// A subpage's own content; the tab's content shows while none is open.
function SubpageBody(props: { store: Store }) {
  return (
    <div class="settings-subpage">
      <Switch>
        <Match when={sub() === KEYS_PAGE}><KeyboardShortcuts store={props.store} /></Match>
        <Match when={sub() === "colours"}><div class="group"><ThemeEditor store={props.store} part="colours" /></div></Match>
        <Match when={sub() === "saved-themes"}><div class="group"><ThemeEditor store={props.store} part="saved" /></div></Match>
        <Match when={sub() === "custom-css"}>
          <div class="group">
            <PrefRow store={props.store} name="custom_css" block label="CSS" hint={`Variables: ${CSS_VARIABLES}.`} />
            <PrefRow store={props.store} name="custom_css_in_extensions" label="Apply it to extension views and widgets" hint={null} />
          </div>
        </Match>
        <Match when={sub() === "eink"}><EinkDisplay /></Match>
        <Match when={sub() === "models" || sub() === "web-search" || sub() === "mcp-servers"}>
          <ModelsPanel store={props.store} part={sub() as ModelsPart} />
        </Match>
        <Match when={sub() === "search-answers"}><SearchAnswers store={props.store} /></Match>
        <Match when={sub() === "webhooks"}><ManagersOnly store={props.store}><Webhooks store={props.store} /></ManagersOnly></Match>
        <Match when={sub() === "mcp-clients"}><McpAccess store={props.store} /></Match>
        <Match when={sub() === "decision-model"}><DecisionModelPanel store={props.store} /></Match>
        <Match when={sub() === "diagnostics"}><Diagnostics store={props.store} /></Match>
        <Match when={tab() === "Integrations" && sub()} keyed>{(id) => <IntegrationPage store={props.store} id={id} />}</Match>
      </Switch>
    </div>
  );
}

function SectionPanel(props: { store: Store; extension?: string | undefined; run?: string | undefined; nav?: Nav | undefined }) {
  return (
    <Show when={subLabel()} fallback={<SectionBody store={props.store} extension={props.extension} run={props.run} nav={props.nav} />}>
      <SubpageBody store={props.store} />
    </Show>
  );
}

function SectionBody(props: { store: Store; extension?: string | undefined; run?: string | undefined; nav?: Nav | undefined }) {
  const store = useStore(props.store);
  const touchPhone = useMedia(TOUCH_PHONE);
  return (
    <Switch>
      <Match when={tab() === "General"}>
        <General store={props.store} />
        <SubpageLinks />
      </Match>
      <Match when={tab() === "Appearance"}>
        <div class="group">
          <PrefRow store={props.store} name="font" />
          <PrefRow store={props.store} name="density" />
          <PrefRow store={props.store} name="text_size" />
          <Show when={!touchPhone()}>
            <PrefRow store={props.store} name="panels" />
          </Show>
          <PrefRow store={props.store} name="tabs" />
        </div>
        <div class="group"><h2>Theme</h2><EinkThemeNote /><ThemeEditor store={props.store} part="presets" /></div>
        <SubpageLinks title="Customise" />
      </Match>
      <Match when={tab() === "Workday"}>
        <Workday store={props.store} />
        <Show when={desktopKeys()}><ActivitySetting store={props.store} /></Show>
        <Notifications store={props.store} />
        <Email store={props.store} />
      </Match>
      <Match when={tab() === "Behaviour"}>
        <AiSettingsPanel store={props.store} />
      </Match>
      <Match when={tab() === "Models and tools"}><SubpageLinks /></Match>
      <Match when={tab() === "History"}><AiHistory store={props.store} run={props.run} nav={props.nav} /></Match>
      <Match when={tab() === "Workspace"}><Workspace store={props.store} /></Match>
      <Match when={tab() === "Tags"}><div class="group"><Tags store={props.store} /></div></Match>
      <Match when={tab() === "Integrations"}>
        <Integrations store={props.store} open={openSub}>
          <div class="group"><CalendarFeeds store={props.store} /></div>
        </Integrations>
        <SubpageLinks />
      </Match>
      <Match when={tab() === "Extensions"}>
        <Extensions store={props.store} focus={props.extension} />
        <ExtensionSources store={props.store} />
      </Match>
      <Match when={tab() === "Data"}>
        <div class="group">
          <Export store={props.store} />
          <Import store={props.store} />
          <SampleContent store={props.store} />
        </div>
      </Match>
      <Match when={tab() === "Sign-in and devices"}>
        <div class="group">
          <Row label={`Signed in as ${store().userName}`}>
            <SignOutButton variant="outline" signOut={() => confirmSignOut(props.store)} />
          </Row>
        </div>
        <SignInMethods store={props.store} />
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
// `settings/extensions/<extension id>` also scrolls to that extension, and
// `settings/history?run=<id>` opens that run.
export function settingsScreen(store: Store, initial?: string, nav?: Nav): Screen {
  const [path, query] = (initial || "").split("?");
  const run = new URLSearchParams(query).get("run") ?? undefined;
  const [name, rest] = path.split("/");
  const slug = name?.toLowerCase();
  const match = slug && SETTINGS_TABS.find((t) => settingsTabSlug(t) === slug);
  if (match) {
    setTab(match);
    const page = rest?.toLowerCase();
    if (SUBPAGES[match]?.some((s) => s.id === page)) setSub(page!);
  }
  const focus = match === "Extensions" && rest ? decodeURIComponent(rest) : undefined;
  const screen = mountScreen(() => <Settings store={store} extension={focus} section={!!match} run={run} nav={nav} />, "page settings");
  // An address this screen set itself (followRoute) is already shown; any
  // other, such as Back, rebuilds the screen for it.
  const show = (route: string) => {
    const [, slug, page] = route.split("?")[0].split("/");
    return !route.includes("?") && settingsTabSlug(tab()) === slug?.toLowerCase() && (sub() ?? undefined) === page?.toLowerCase();
  };
  return { ...screen, show };
}
