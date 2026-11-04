import { For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { Notification } from "../types";
import { Button } from "~/ui/button";
import { attempt } from "../notify";
import { fmtRelative } from "../format";

// Opens what a notification's Rails path points at, when the client has a
// screen for it. The path is "/<account id>/<rest>".
export function follow(nav: Pick<Nav, "go" | "task">, path: string | null | undefined): boolean {
  const rest = (path || "").replace(/^\/[^/]+\//, "");
  let m: RegExpMatchArray | null;
  if ((m = rest.match(/^routines\/([^/]+)/))) nav.go(`routines/${m[1]}`);
  else if ((m = rest.match(/^pages\/([^/]+)$/))) nav.go(`page/${m[1]}`);
  else if ((m = rest.match(/^tasks\/([^/]+)$/))) nav.task(m[1]);
  else if (rest.startsWith("settings")) nav.go("settings");
  else if (["today", "inbox", "tasks"].includes(rest)) nav.go(rest);
  else return false;
  return true;
}

export function Notifications(props: { store: Store; nav: Pick<Nav, "go" | "task">; compact?: boolean }) {
  const store = useStore(props.store);
  function open(n: Notification) {
    if (!n.read_at) attempt(() => props.store.markNotification(n.id));
    follow(props.nav, n.path);
  }
  const readAll = () => <Button size="sm" variant="outline" onClick={() => attempt(() => props.store.readAllNotifications())}>Mark all read</Button>;
  return (
    <>
      <Show when={!props.compact} fallback={<div class="pop-head">Notifications<Show when={store().unreadCount}>{readAll()}</Show></div>}>
        <header>
          <h1>Notifications</h1>
          <Show when={store().unreadCount}><div class="actions">{readAll()}</div></Show>
        </header>
      </Show>
      <For each={store().notificationList} fallback={<div class="empty">Nothing yet</div>}>{(n) => (
        <button class={n.read_at ? "notif" : "notif unread"} onClick={() => open(n)}>
          <span class="body">
            <span class="title">{n.title}</span>
            <Show when={n.body}><span class="muted"> {n.body}</span></Show>
          </span>
          <span class="when">{fmtRelative(n.created_at)}</span>
        </button>
      )}</For>
    </>
  );
}

export function notificationsScreen(store: Store, nav: Nav): Screen {
  return mountScreen(() => <Notifications store={store} nav={nav} />);
}
