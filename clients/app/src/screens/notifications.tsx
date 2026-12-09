import { createResource, For, type JSX, Show } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { Device, Notification } from "../types";
import { confirmFullAccess, lostReach, scopeWords, syncedScopes } from "../workflow_access";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { attempt } from "../notify";
import { fmtRelative } from "../format";

// Opens what a notification's Rails path points at, when the client has a
// screen for it. The path is "/<account id>/<rest>".
function target(path: string | null | undefined): ((nav: Pick<Nav, "go" | "task">) => void) | null {
  const rest = (path || "").replace(/^\/[^/]+\//, "");
  let m: RegExpMatchArray | null;
  if ((m = rest.match(/^routines\/([^/]+)/))) { const id = m[1]; return (nav) => nav.go(`routines/${id}`); }
  if ((m = rest.match(/^pages\/([^/]+)$/))) { const id = m[1]; return (nav) => nav.go(`page/${id}`); }
  if ((m = rest.match(/^tasks\/([^/]+)$/))) { const id = m[1]; return (nav) => nav.task(id); }
  // The server's "settings/ai" is the Models and tools section here.
  if ((m = rest.match(/^settings\/ai\?workflow=([^&]+)$/))) { const id = m[1]; return (nav) => nav.go(`settings/models-and-tools?workflow=${id}`); }
  if (rest === "settings/encryption") return (nav) => nav.go("settings/encryption");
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
type Limited = { workflow_id: string; name: string; client?: string; provider?: string; unreached: string[] };

// A `workflow_limited` notification's data, when it has all of it.
function limited(n: Notification): Limited | null {
  const d = n.data;
  if (n.kind !== "workflow_limited" || !d?.workflow_id) return null;
  const base = { workflow_id: d.workflow_id, unreached: d.unreached ?? [] };
  if (d.client) return { ...base, name: d.client.name, client: d.client.id };
  if (d.integration) return { ...base, name: d.integration.name, provider: d.integration.provider };
  return null;
}

// The server titles it "<client> started <workflow> with limited reach".
function limitedTitle(n: Notification, l: Limited) {
  const prefix = `${l.name} started `;
  const suffix = " with limited reach";
  return n.title.startsWith(prefix) && n.title.endsWith(suffix) ? `${n.title.slice(prefix.length, -suffix.length)} ran with limited access` : n.title;
}

function limitedBody(l: Limited, devices: Device[]) {
  const scopes = l.provider ? syncedScopes(l.provider) : devices.find((d) => d.id === l.client)?.scopes;
  const started = scopes ? `${l.name} started it and can only ${scopeWords(scopes)}` : `${l.name} started it with its own access`;
  return l.unreached.length ? `${started}, so the run couldn't ${lostReach(l.unreached)}.` : `${started}, so it ran without web pages, remote servers or your own instructions.`;
}

// The sidebar's notification popover.
export function Notifications(props: { store: Store; nav: Pick<Nav, "go" | "task"> }) {
  const store = useStore(props.store);
  const read = (n: Notification) => { if (!n.read_at) attempt(() => props.store.markNotification(n.id)); };
  function open(n: Notification) {
    read(n);
    follow(props.nav, n.path);
  }
  // A limited run's notification names the client's reach, which the
  // device list has; read once, only when one is shown.
  const [devices] = createResource(() => store().notificationList.some((n) => limited(n)?.client), () => props.store.api.devices().catch(() => [] as Device[]));
  // Either answer marks it read, which takes the buttons away.
  async function answer(n: Notification, l: Limited, access: "full" | "limited") {
    if (access === "full" && !(await confirmFullAccess(l.name, !!l.provider))) return;
    const api = props.store.api;
    if (await attempt(() => (l.provider ? api.setWorkflowIntegration(l.workflow_id, l.provider, access) : api.setWorkflowClient(l.workflow_id, l.client!, access)))) read(n);
  }
  // Title, body and time on lines of their own, the full width of the popover.
  const text = (n: Notification, action?: JSX.Element) => (
    <>
      <span class="title">{n.title}</span>
      <Show when={n.body}><span class="text"> {n.body}</span></Show>
      <span class="meta"><span class="when">{fmtRelative(n.created_at)}</span>{action}</span>
    </>
  );
  return (
    <>
      <div class="pop-head">
        Notifications
        <Show when={store().unreadCount}>
          <Button size="sm" variant="outline" onClick={() => attempt(() => props.store.readAllNotifications())}>Mark all read</Button>
        </Show>
      </div>
      <For each={store().notificationList} fallback={<EmptyState size="line" title="No notifications" />}>{(n) => (
        <Show when={limited(n)} fallback={
        // A notification with nowhere to go is text with its own "Mark read",
        // not a button that opens nothing.
        <Show
          when={target(n.path)}
          fallback={
            <div class={n.read_at ? "notif plain" : "notif plain unread"}>
              {text(n, <Show when={!n.read_at}><Button size="sm" variant="ghost" class="h-6 px-1 py-0" onClick={() => read(n)}>Mark read</Button></Show>)}
            </div>
          }
        >
          <button class={n.read_at ? "notif" : "notif unread"} onClick={() => open(n)}>{text(n)}</button>
        </Show>
        }>{(l) => (
          // Its answers sit beside the text, so the row is not one button.
          <div class={n.read_at ? "notif plain" : "notif plain unread"}>
            <button type="button" class="title" onClick={() => open(n)}>{limitedTitle(n, l())}</button>
            <span class="text"> {limitedBody(l(), devices() ?? [])}</span>
            <span class="meta">
              <span class="when">{fmtRelative(n.created_at)}</span>
              <Show when={!n.read_at}>
                <Button size="sm" variant="outline" class="h-6 px-2 py-0" onClick={() => answer(n, l(), "full")}>Allow for this workflow</Button>
                <Button size="sm" variant="ghost" class="h-6 px-1 py-0" onClick={() => answer(n, l(), "limited")}>Keep limited</Button>
              </Show>
            </span>
          </div>
        )}</Show>
      )}</For>
    </>
  );
}
