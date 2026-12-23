import { type Component, createMemo, createResource, createSignal, For, type JSX, on, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { Check, ChevronDown, ChevronRight } from "lucide-solid";
import { ownMenu } from "../menu_target";
import type { Action } from "../actions/action";
import { useStore } from "../solid";
import { eventStarted, isRoutineNotification, needsAttention, notificationRow, type Store } from "../store";
import type { Nav } from "./shell";
import type { Device, NoticeAction, Notification } from "../types";
import { confirmFullAccess, scopeKinds, syncedScopes } from "../workflow_access";
import { ApiError } from "../api";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { attempt, errorText, notice } from "../notify";
import { setLevel } from "../workflow_levels";
import { fetchActivity } from "../activity";
import { isSentNotification } from "../ai_session";
import { fmtRelative } from "../format";
import { confirmLeave } from "./confirm";
import { ReceiptLine } from "./receipts";

// Opens what a notification's Rails path points at, when the client has a
// screen for it. The path is "/<account id>/<rest>".
function target(path: string | null | undefined): ((nav: Pick<Nav, "go" | "task">) => void) | null {
  const rest = (path || "").replace(/^\/[^/]+\//, "");
  let m: RegExpMatchArray | null;
  if ((m = rest.match(/^routines\/([^/]+)/))) { const id = m[1]; return (nav) => nav.go(`routines/${id}`); }
  if ((m = rest.match(/^pages\/([^/]+)$/))) { const id = m[1]; return (nav) => nav.go(`page/${id}`); }
  if ((m = rest.match(/^tasks\/([^/]+)$/))) { const id = m[1]; return (nav) => nav.task(id); }
  // The server's "settings/ai?workflow=" is Workflows and agents here.
  if ((m = rest.match(/^settings\/ai\?workflow=([^&]+)$/))) { const id = m[1]; return (nav) => nav.go(`workflows?workflow=${id}`); }
  if (rest === "settings/encryption" || rest === "settings/workspace" || rest === "settings/extensions") return (nav) => nav.go(rest);
  if (rest.startsWith("settings")) return (nav) => nav.go("settings");
  if (["today", "tasks", "inbox", "workflows?tab=agents", "activity"].includes(rest)) return (nav) => nav.go(rest);
  return null;
}

export function follow(nav: Pick<Nav, "go" | "task">, path: string | null | undefined): boolean {
  const open = target(path);
  open?.(nav);
  return !!open;
}

// Opens the path of a system notification that was clicked. It can come from
// the page's address, which anyone can write, so it opens only a workspace
// the person is in. A task may not have reached this device yet.
export async function followClicked(store: Store, nav: Pick<Nav, "go" | "task">, path: string) {
  const account = /^\/([^/]+)\//.exec(path)?.[1];
  if (!account || !target(path)) return;
  if (account !== store.accountId) {
    if (!store.accounts.some((a) => a.id === account) || !(await confirmLeave(store, "Switch"))) return;
    await store.switchWorkspace(account);
  }
  const task = /^\/[^/]+\/tasks\/([^/]+)$/.exec(path)?.[1];
  if (task && !store.tasks.has(task)) {
    await store.idle();
    if (!store.tasks.has(task)) await store.sync();
    if (store.accountId !== account) return;
    if (!store.tasks.has(task) && (store.offline || store.error)) return nav.go("tasks");
  }
  follow(nav, path);
}

// The starter is a client of the member's (`client` holds its id) or a
// connected account (`provider`).
// `ran` is false when the workflow's step was not run for the starter.
type Limited = { workflow_id: string; workflow?: string | undefined; ran: boolean; name: string; client?: string; provider?: string; unreached: string[] };

// A `workflow_limited` notification's data, when it has all of it.
function limited(n: Notification): Limited | null {
  const d = n.data;
  if (n.kind !== "workflow_limited" || !d?.workflow_id) return null;
  const base = { workflow_id: d.workflow_id, workflow: d.workflow_name, ran: d.ran !== false, unreached: d.unreached ?? [] };
  if (d.client) return { ...base, name: d.client.name, client: d.client.id };
  if (d.integration) return { ...base, name: d.integration.name, provider: d.integration.provider };
  return null;
}

// Older notifications have no `workflow_name`; their title reads
// "<client> started <workflow> with limited reach".
function workflowName(n: Notification, l: Limited) {
  if (l.workflow) return l.workflow;
  const prefix = `${l.name} started `;
  const suffix = " with limited reach";
  return n.title.startsWith(prefix) && n.title.endsWith(suffix) ? n.title.slice(prefix.length, -suffix.length) : null;
}
function limitedTitle(n: Notification, l: Limited) {
  const name = workflowName(n, l);
  if (!name) return n.title;
  return l.ran ? `${name} ran with limited access` : `${name} did not run`;
}

function limitedBody(n: Notification, l: Limited, devices: Device[]) {
  if (!l.ran) return n.body ?? "";
  const scopes = l.provider ? syncedScopes(l.provider) : devices.find((d) => d.id === l.client)?.scopes;
  const started = scopes ? `Started by ${l.name}, which can only reach ${scopeKinds(scopes) || "nothing"}.` : `Started by ${l.name}, with its own access.`;
  return l.unreached.length ? started : `${started} It ran without web pages, remote servers or your Behaviour instructions.`;
}

// The server titles an `extension_updated` notification "Updated <name> to <version>".
function extensionUpdate(n: Notification) {
  const m = n.kind === "extension_updated" ? n.title.match(/^Updated (.+) to (\S+)$/) : null;
  return m ? { name: m[1], version: m[2] } : null;
}

// One row: `n` is shown, `all` is every notification it stands for, and
// they are marked read together.
type Item = { n: Notification; all: Notification[]; title: string };
// `key` stays the same while the row's notifications change, so the row
// keeps its element and focus. `items`: the extensions a group row opens to.
type Row = Item & { key: string; attention: boolean; items?: Item[] };

// Whether a row shows the same after a sync, so it keeps its element and the
// focus. An answer is a function, so a notification with some is compared as
// an object.
const sameNotification = (a: Notification, b: Notification) => a === b || (!a.actions && !b.actions && JSON.stringify(a) === JSON.stringify(b));
const sameItem = (a: Item, b: Item) => a.title === b.title && a.all.length === b.all.length && a.all.every((n, i) => sameNotification(n, b.all[i]));

const newest = <T,>(list: T[], at: (x: T) => string) => list.reduce((a, b) => (at(b) > at(a) ? b : a));

// Unread notifications that need the person come first; the rest keep the
// store's order. A workflow that runs every day says the same thing each
// time, so its notifications fold into the newest. One day's updates of an
// extension fold into one row naming the latest version, and a day on which
// several extensions updated is one row that opens to show them. `started`
// tells which events' reminders go below.
function buildRows(list: Notification[], started: (n: Notification) => boolean): Row[] {
  const folds = new Map<string, Item>();
  const days = new Map<string, Map<string, Notification[]>>();
  const out: Row[] = [];
  for (const n of list) {
    const update = extensionUpdate(n);
    if (update) {
      const day = new Date(n.created_at).toDateString();
      let names = days.get(day);
      if (!names) {
        names = new Map();
        days.set(day, names);
        out.push({ n, all: [], title: "", key: `updates ${day}`, attention: false });
      }
      names.set(update.name, [...(names.get(update.name) ?? []), n]);
      continue;
    }
    const key = notificationRow(n);
    const fold = folds.get(key);
    if (fold) { fold.all.push(n); continue; }
    const row: Row = { n, all: [n], title: n.title, key, attention: needsAttention(n, started(n)) };
    folds.set(key, row);
    out.push(row);
  }
  const rows = out.map((row): Row => {
    if (row.all.length) return row;
    // Unread ones come first in the list, so the latest is found by time.
    const items = [...days.get(row.key.slice("updates ".length))!.values()].map((all) => {
      const n = newest(all, (x) => x.created_at);
      const update = extensionUpdate(n)!;
      return { n, all, title: `${update.name} updated to ${update.version}` };
    });
    if (items.length === 1) return { ...row, ...items[0] };
    const all = items.flatMap((i) => i.all);
    return { ...row, n: newest(items, (i) => i.n.created_at).n, all, title: `${items.length} extensions updated`, items };
  });
  return [...rows.filter((r) => r.attention), ...rows.filter((r) => !r.attention)];
}

// The sidebar's notification popover, and the phone's sheet, which passes
// its dialog title as `Title`.
export function Notifications(props: { store: Store; nav: Pick<Nav, "go" | "task">; Title?: Component<{ children: JSX.Element }> }) {
  const store = useStore(props.store);
  // An event that starts while the list is open leaves its row in place until
  // the next opening, so that no row moves under the pointer or loses focus.
  const started = new Map<string, boolean>();
  const startedAtOpen = (n: Notification) => {
    if (!started.has(n.id)) started.set(n.id, eventStarted(n));
    return started.get(n.id)!;
  };
  const rows = createMemo(on(store, (s) => buildRows(s.notificationList, startedAtOpen)));
  const [expanded, setExpanded] = createSignal<string | null>(null);
  const read = (...all: Notification[]) => {
    for (const n of all) if (!n.read_at) attempt(() => props.store.markNotification(n.id));
  };
  function act(n: Notification, a: NoticeAction) {
    if ("go" in a) { read(n); return props.nav.go(a.go); }
    attempt(async () => { await a.run(); props.store.dismissNotice(n.id); read(n); });
  }
  // A workflow's first run on Auto.
  const actionsOf = (n: Notification): NoticeAction[] | undefined => {
    if (n.actions) return n.actions;
    const id = n.kind === "workflow_auto" && !n.read_at ? n.data?.workflow_id : undefined;
    if (!id) return undefined;
    const name = n.data?.workflow_name ?? "Workflow";
    return [{ label: "Back to Ask", run: () => setLevel(props.store.api, { id, name, level: "auto" }, "ask") }];
  };
  function open(n: Notification, all: Notification[] = [n]) {
    read(...all);
    follow(props.nav, n.path);
  }
  // A limited run's notification names the client's reach, which the
  // device list has; read once, only when one is shown.
  const [devices] = createResource(() => store().notificationList.some((n) => limited(n)?.client), () => props.store.api.devices().catch(() => [] as Device[]));
  // Either answer marks it read, which takes the buttons away, as does a
  // workflow or client that is gone.
  async function answer(n: Notification, l: Limited, access: "full" | "limited") {
    if (access === "full" && !(await confirmFullAccess(l.name, !!l.provider, l.unreached))) return;
    const api = props.store.api;
    try {
      await (l.provider ? api.setWorkflowIntegration(l.workflow_id, l.provider, access) : api.setWorkflowClient(l.workflow_id, l.client!, access));
    } catch (e) {
      if (!(e instanceof ApiError && (e.status === 404 || e.status === 422))) return void notice({ kind: "failed", text: errorText(e) });
      read(n);
      return void notice({ text: "That workflow or client no longer exists." });
    }
    read(n);
    if (access === "full") notice({ text: `${l.name} has full access to ${workflowName(n, l) ?? "this workflow"}` });
  }
  const cls = (item: Item, unread: boolean, extra = "") =>
    `notif${extra}${unread ? " unread" : ""}${isRoutineNotification(item.n) || eventStarted(item.n) ? " routine" : ""}`;
  // A reminder names its event's start in the workspace's time format, or as
  // the server wrote it when it has no `starts_at`.
  const bodyOf = (n: Notification) => {
    const at = n.kind === "event_reminder" ? store().clock(n.data?.starts_at) : "";
    const body = at ? `Starts at ${at}` : n.body;
    return eventStarted(n) ? body?.replace(/^Starts at /, "Was due to start at ") : body;
  };
  // A review's title already gives the total over all its runs.
  const times = (item: Item) => (item.all.length > 1 && !isRoutineNotification(item.n) && item.n.kind !== "workflow_review" ? item.all.length : 0);
  // The title and its time on one line, the body under them. `title` is
  // the title's own element, a button on a row whose answers sit beside it.
  const text = (item: Item, unread: boolean, title?: JSX.Element, body?: string) => (
    <>
      <span class="mark" aria-hidden="true" />
      <Show when={unread}><span class="sr-only">Unread: </span></Show>
      <span class="head">
        {title ?? <span class="title" title={item.title}>{item.title}</span>}
        <span class="meta"><span class="when">{fmtRelative(item.n.created_at)}</span></span>
      </span>
      <Show when={times(item)}>{(n) => <span class="meta count">{n()} times</span>}</Show>
      <Show when={body ?? bodyOf(item.n)}>{(line) => <span class="text">{line()}</span>}</Show>
    </>
  );
  // A right-click on a notification offers what its row does: open it,
  // its own answers, and Mark read.
  const menuOf = (item: Item) => (el: HTMLElement) => ownMenu(el, (): Action[] => {
    const { n, all } = item;
    const out: Action[] = [];
    const answers = actionsOf(n);
    const l = limited(n);
    if (answers) out.push(...answers.map((a) => ({ label: a.label, run: () => act(n, a) })));
    else if (l) {
      out.push({ label: "Open", glyph: ChevronRight, run: () => open(n) });
      if (!n.read_at) out.push({ label: "Give full access", run: () => answer(n, l, "full") }, { label: "Keep limited", run: () => answer(n, l, "limited") });
    } else if (target(n.path)) out.push({ label: "Open", glyph: ChevronRight, run: () => open(n, all) });
    else if (all.some((x) => !x.read_at)) out.push({ label: "Mark read", glyph: Check, run: () => read(...all) });
    return out;
  });
  const row = (item: Item) => {
    const { n, all } = item;
    const unread = all.some((x) => !x.read_at);
    return (
      <Show when={!actionsOf(n)} fallback={
        <div ref={menuOf(item)} class={cls(item, unread, " plain")}>
          {text(item, unread)}
          <span class="notif-actions">
            <For each={actionsOf(n)}>{(a, i) => (
              <Button size="sm" variant={i() === 0 ? "outline" : "ghost"} onClick={() => act(n, a)}>{a.label}</Button>
            )}</For>
          </span>
        </div>
      }>
        <Show when={limited(n)} fallback={
          // A notification with nowhere to go is text with its own "Mark read",
          // not a button that opens nothing.
          <Show when={target(n.path)} fallback={
            <div ref={menuOf(item)} class={cls(item, unread, " plain")}>
              {text(item, unread)}
              <Show when={unread}>
                <span class="notif-actions"><Button variant="link" tone="quiet" onClick={() => read(...all)}>Mark read</Button></span>
              </Show>
            </div>
          }>
            <button type="button" ref={menuOf(item)} class={cls(item, unread)} onClick={() => open(n, all)}>
              {text(item, unread)}
              <ChevronRight size={16} class="go" aria-hidden="true" />
            </button>
          </Show>
        }>{(l) => (
          // Its answers sit beside the text, so the row is not one button.
          <div ref={menuOf(item)} class={cls(item, !n.read_at, " plain limited")}>
            {text(item, !n.read_at, <button type="button" class="title" onClick={() => open(n)}>{limitedTitle(n, l())}</button>, limitedBody(n, l(), devices() ?? []))}
            <Show when={!n.read_at}>
              <span class="notif-actions">
                <Button size="sm" variant="outline" onClick={() => answer(n, l(), "full")}>Give full access</Button>
                <Button size="sm" variant="ghost" onClick={() => answer(n, l(), "limited")}>Keep limited</Button>
              </span>
            </Show>
          </div>
        )}</Show>
      </Show>
    );
  };
  // Opening a day's updates shows each of them, so it marks them read.
  function toggle(r: Row) {
    if (expanded() === r.key) return setExpanded(null);
    setExpanded(r.key);
    read(...r.all);
  }
  const byKey = createMemo(() => new Map(rows().map((r) => [r.key, r])));
  const keys = createMemo(() => rows().map((r) => r.key), undefined, { equals: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]) });
  return (
    <>
      <div class="pop-head">
        <Dynamic component={props.Title ?? "span"}>Notifications</Dynamic>
        <Show when={store().attentionCount}>{(n) => <span class="pop-new">{n()} new</span>}</Show>
        <Show when={store().unreadCount}>
          <Button variant="link" tone="quiet" onClick={() => attempt(() => props.store.readAllNotifications())}>Mark all read</Button>
        </Show>
      </div>
      <Show when={rows().length} fallback={<EmptyState size="line" class="notif-empty" title="No notifications" />}>
        <ul class="notif-list" role="list">
          <For each={keys()}>{(key, i) => {
            // The last row under this key, while For removes a key that left.
            const r = createMemo<Row>((last) => byKey().get(key) ?? last, byKey().get(key)!, { equals: sameItem });
            return (
              <li classList={{ split: i() > 0 && !r().attention && !!byKey().get(keys()[i() - 1])?.attention }}>
                <Show when={r().items} fallback={<Show when={r()} keyed>{row}</Show>}>{(items) => {
                  // The button stays while its notifications are marked
                  // read, so it keeps the focus.
                  const unread = () => r().all.some((x) => !x.read_at);
                  return (
                    <>
                      <button type="button" class={cls(r(), unread(), " fold")} aria-expanded={expanded() === key ? "true" : "false"} onClick={() => toggle(r())}>
                        <Show when={r()} keyed>{(cur) => text(cur, unread(), undefined, items().map((item) => extensionUpdate(item.n)!.name).join(", "))}</Show>
                        <ChevronDown size={16} class="go" aria-hidden="true" />
                      </button>
                      <Show when={expanded() === key}>
                        <ul class="notif-list nested" role="list">
                          <For each={items()}>{(item) => <li>{row(item)}</li>}</For>
                        </ul>
                      </Show>
                    </>
                  );
                }}</Show>
              </li>
            );
          }}</For>
        </ul>
      </Show>
      <NotByYou store={props.store} nav={props.nav} />
    </>
  );
}

// The last changes others made: members, the AI, workflows, clients and
// extensions, without the notifications they sent, which are in the list
// above. The bell counts only notifications.
function NotByYou(props: { store: Store; nav: Pick<Nav, "go" | "task"> }) {
  const [receipts, { mutate }] = createResource(async () => {
    const page = await fetchActivity(props.store.api, { limit: 30 });
    return page.receipts
      .filter((r) => r.writer.kind !== "you" && !(r.actions.length && r.actions.every(isSentNotification)))
      .slice(0, 10)
      .map((r) => ({ ...r, actions: r.actions.filter((a) => !isSentNotification(a)) }));
  });
  return (
    <Show when={!receipts.error && receipts()?.length}>
      <div class="pop-head notif-others">
        <span>Not by you</span>
        <Button variant="link" tone="quiet" onClick={() => props.nav.go("activity")}>All activity</Button>
      </div>
      <ul class="uc-receipt-list notif-receipts">
        <For each={receipts()}>{(r) => (
          <ReceiptLine store={props.store} nav={props.nav} receipt={r} time={fmtRelative(r.at)}
            onChange={(next) => mutate((all) => all?.map((x) => (x.id === next.id ? next : x)))} />
        )}</For>
      </ul>
    </Show>
  );
}
