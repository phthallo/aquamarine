// Whether this browser shows notifications, and which workspace the server
// pushes to it. Part of the startup scripts, so subscribing itself is in
// push.ts, loaded when needed. The desktop and Android apps have no web push
// and never write either key.
import type { Store } from "./store";
import { askToNotify, inTauri } from "./platform";

// Switched off by the person. web_boot.js keeps it through a new sign-in.
export const ALERTS_OFF = "alerts_off";
// The workspace the last accepted subscription was for.
export const PUSH_ACCOUNT = "push_account";

export const alertsOff = (store: Store) => store.read(ALERTS_OFF) === "true";

// The server's push shows these notifications, or the person wants none, so
// a sync must not show them as well.
export const syncStaysQuiet = (store: Store, account: string) => alertsOff(store) || store.read(PUSH_ACCOUNT) === account;

export type DeviceAlerts = "on" | "off" | "blocked" | "unsupported";

export function deviceAlerts(store: Store): DeviceAlerts {
  if (inTauri() || typeof Notification === "undefined") return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  return Notification.permission === "granted" && !alertsOff(store) ? "on" : "off";
}

// Asks for leave to show notifications, then has the server push them here.
// A browser asks only during a click or key press, so nothing may be awaited
// before askToNotify. Picking a reminder does not undo switching them off.
export async function askForAlerts(store: Store): Promise<boolean> {
  if (alertsOff(store)) return false;
  const allowed = await askToNotify().catch(() => false);
  store.changed();
  if (allowed && !inTauri()) await import("./push").then((m) => m.subscribe(store)).catch(() => {});
  return allowed;
}

export async function setAlerts(store: Store, on: boolean) {
  store.write(ALERTS_OFF, on ? null : "true");
  store.changed();
  if (on) await askForAlerts(store);
  else await import("./push").then((m) => m.unsubscribe(store, store.api)).catch(() => {});
}

// Renews the subscription for each workspace this tab opens, without asking.
export function watchPush(store: Store) {
  if (inTauri()) return;
  let last: string | null = null;
  const check = () => {
    const account = store.signedIn ? store.accountId : null;
    if (account === last) return;
    last = account;
    if (account && deviceAlerts(store) === "on") void import("./push").then((m) => m.subscribe(store)).catch(() => {});
  };
  store.subscribe(check);
  check();
}
