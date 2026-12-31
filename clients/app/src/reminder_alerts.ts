// Shows the notifications of the kinds below as system notifications, once
// per device. They reach the device with the next sync, so one shows up to a
// sync late; one older than FRESH_MS (the device was off or offline) only
// stays in the notifications list. One held for quiet hours is dated from its
// release.

import type { Store } from "./store";
import type { Notification } from "./types";
import { systemNotify } from "./platform";
import { syncStaysQuiet } from "./push_state";

export const TASK_REMINDER = "task_reminder";
// The same list as `ALERTED` in the server's routes/notifications.rs.
// `workflow_review`: a workflow run's changes wait in Needs you.
// `workflow_notice`: what a "Notify me" step says. `workflow_paused`: a
// workflow was paused because its runs kept failing.
const ALERTED = [TASK_REMINDER, "event_reminder", "birthday", "digest", "workflow_review", "workflow_notice", "workflow_paused"];
const FRESH_MS = 10 * 60 * 1000;
const KEPT = 200;
const shownKey = (account: string) => `reminders_shown:${account}`;

// A workflow's notice shows again when its run adds a title to it.
const alertKey = (n: Notification) => (n.data?.more ? `${n.id}:${n.data.more}` : n.id);

// The reminders to show now: fresh, unread and not shown on this device.
export function dueAlerts(notifications: Iterable<Notification>, shown: Set<string>, now = Date.now()) {
  return [...notifications].filter((n) =>
    ALERTED.includes(n.kind) && !n.data?.quiet && !n.read_at && !shown.has(alertKey(n)) && now - Date.parse(n.created_at) <= FRESH_MS);
}

export function watchReminders(store: Store, notify = systemNotify) {
  const check = () => {
    const account = store.accountId;
    if (!account || !store.hasWorkspace) return;
    let shown: string[];
    try {
      shown = JSON.parse(store.read(shownKey(account)) || "[]");
    } catch {
      shown = [];
    }
    const due = dueAlerts(store.notifications.values(), new Set(shown));
    if (!due.length) return;
    store.write(shownKey(account), JSON.stringify([...shown, ...due.map(alertKey)].slice(-KEPT)));
    if (syncStaysQuiet(store, account)) return;
    for (const n of due) void notify(n.title, n.body || undefined, n.path, n.id).catch(() => {});
  };
  store.subscribe(check);
  check();
}
