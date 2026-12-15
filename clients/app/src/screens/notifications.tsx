import { type Component, createMemo, createResource, For, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { ChevronRight } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { Device, NoticeAction, Notification } from "../types";
import { confirmFullAccess, scopeKinds, syncedScopes } from "../workflow_access";
import { ApiError } from "../api";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { attempt, errorText, note } from "../notify";
import { fmtRelative } from "../format";

// Kinds whose notifications of one workflow fold into one row.
const FOLDED = ["workflow_review", "workflow_failed"];

// Opens what a notification's Rails path points at, when the client has a
// screen for it. The path is "/<account id>/<rest>".
function target(path: string | null | undefined): ((nav: Pick<Nav, "go" | "task">) => void) | null {
  const rest = (path || "").replace(/^\/[^/]+\//, "");
  let m: RegExpMatchArray | null;
  if ((m = rest.match(/^routines\/([^/]+)/))) { const id = m[1]; return (nav) => nav.go(`routines/${id}`); }
  if ((m = rest.match(/^pages\/([^/]+)$/))) { const id = m[1]; return (nav) => nav.go(`page/${id}`); }
  if ((m = rest.match(/^tasks\/([^/]+)$/))) { const id = m[1]; return (nav) => nav.task(id); }
  // The server's "settings/ai?workflow=" is the Workflows section here.
  if ((m = rest.match(/^settings\/ai\?workflow=([^&]+)$/))) { const id = m[1]; return (nav) => nav.go(`settings/workflows?workflow=${id}`); }
  if (rest === "settings/encryption") return (nav) => nav.go("settings/encryption");
  if (rest === "settings/workspace") return (nav) => nav.go("settings/workspace");
  if (rest.startsWith("settings")) return (nav) => nav.go("settings");
  if (["today", "tasks", "inbox"].includes(rest)) return (nav) => nav.go(rest);
  return null;
}

export function follow(nav: Pick<Nav, "go" | "task">, path: string | null | undefined): boolean {
  const open = target(path);
  open?.(nav);
  return !!open;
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

// The sidebar's notification popover, and the phone's sheet, which passes
// its dialog title as `Title`.
export function Notifications(props: { store: Store; nav: Pick<Nav, "go" | "task">; Title?: Component<{ children: JSX.Element }> }) {
  const store = useStore(props.store);
  // A workflow that runs every day says the same thing each time: its
  // notifications show as one row, the newest, with how many there are.
  const rows = createMemo(() => {
    const groups = new Map<string, Notification[]>();
    const out: { n: Notification; all: Notification[] }[] = [];
    for (const n of store().notificationList) {
      const key = FOLDED.includes(n.kind) && n.path ? `${n.kind} ${n.path}` : null;
      const group = key ? groups.get(key) : undefined;
      if (group) { group.push(n); continue; }
      const all = [n];
      if (key) groups.set(key, all);
      out.push({ n, all });
    }
    return out;
  });
  const read = (...all: Notification[]) => {
    for (const n of all) if (!n.read_at) attempt(() => props.store.markNotification(n.id));
  };
  function act(n: Notification, a: NoticeAction) {
    if ("go" in a) { read(n); return props.nav.go(a.go); }
    attempt(async () => { await a.run(); props.store.dismissNotice(n.id); });
  }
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
      if (!(e instanceof ApiError && (e.status === 404 || e.status === 422))) return void note(errorText(e), "error");
      read(n);
      return void note("That workflow or client no longer exists.");
    }
    read(n);
    if (access === "full") note(`${l.name} has full access to ${workflowName(n, l) ?? "this workflow"}`);
  }
  // Title, body and time on lines of their own, the full width of the popover.
  const text = (n: Notification, all: Notification[], action?: JSX.Element) => (
    <>
      <span class="title">{n.title}</span>
      <Show when={n.body}><span class="text"> {n.body}</span></Show>
      <span class="meta">
        <span class="when">{fmtRelative(n.created_at)}</span>
        <Show when={all.length > 1}><span class="when"> · {all.length} times</span></Show>
        {action}
      </span>
    </>
  );
  return (
    <>
      <div class="pop-head">
        <Dynamic component={props.Title ?? "span"}>Notifications</Dynamic>
        <Show when={store().unreadCount}>
          <Button size="sm" variant="outline" onClick={() => attempt(() => props.store.readAllNotifications())}>Mark all read</Button>
        </Show>
      </div>
      <For each={rows()} fallback={<EmptyState size="line" title="No notifications" />}>{({ n, all }) => {
        const unread = all.some((x) => !x.read_at);
        return (
        <Show when={!n.actions} fallback={
          <div class={unread ? "notif plain unread" : "notif plain"}>
            {text(n, all)}
            <span class="notif-actions">
              <For each={n.actions}>{(a, i) => (
                <Button size="sm" variant={i() === 0 ? "outline" : "ghost"} onClick={() => act(n, a)}>{a.label}</Button>
              )}</For>
            </span>
          </div>
        }>
        <Show when={limited(n)} fallback={
        // A notification with nowhere to go is text with its own "Mark read",
        // not a button that opens nothing.
        <Show
          when={target(n.path)}
          fallback={
            <div class={unread ? "notif plain unread" : "notif plain"}>
              {text(n, all, <Show when={unread}><Button size="sm" variant="ghost" class="h-6 px-1 py-0" onClick={() => read(...all)}>Mark read</Button></Show>)}
            </div>
          }
        >
          <button class={unread ? "notif unread" : "notif"} onClick={() => open(n, all)}>{text(n, all)}<ChevronRight size={16} class="go" aria-hidden="true" /></button>
        </Show>
        }>{(l) => (
          // Its answers sit beside the text, so the row is not one button.
          <div class={n.read_at ? "notif plain limited" : "notif plain limited unread"}>
            <span class="head">
              <button type="button" class="title" onClick={() => open(n)}>{limitedTitle(n, l())}</button>
              <span class="when">{fmtRelative(n.created_at)}</span>
            </span>
            <span class="text">{limitedBody(n, l(), devices() ?? [])}</span>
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
      }}</For>
    </>
  );
}
