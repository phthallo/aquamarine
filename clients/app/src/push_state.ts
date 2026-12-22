// Whether this device shows notifications, and which workspace the server
// pushes to it. Part of the startup scripts, so subscribing itself is in
// push.ts, loaded when needed. The desktop app has no web push and never
// writes either key.
import type { Store } from "./store";
import { askToNotify, desktopKeys as onDesktop, inTauriMobile } from "./platform";

// Switched off by the person. web_boot.js keeps it through a new sign-in.
export const ALERTS_OFF = "alerts_off";
// The workspace the last accepted subscription was for.
export const PUSH_ACCOUNT = "push_account";

export const alertsOff = (store: Store) => store.read(ALERTS_OFF) === "true";

// The server's push shows these notifications, or the person wants none, so
// a sync must not show them as well.
export const syncStaysQuiet = (store: Store, account: string) => alertsOff(store) || store.read(PUSH_ACCOUNT) === account;

export type DeviceAlerts = "on" | "off" | "blocked" | "unsupported";

// Android's own answer: its plugin sets Notification.permission once, when the
// page loads, and the person can change it in Android's settings after that.
let androidPermission: NotificationPermission | null = null;

export async function readPermission() {
  const { invoke } = await import("@tauri-apps/api/core");
  const allowed = await invoke<boolean | null>("plugin:notification|is_permission_granted");
  androidPermission = allowed == null ? "default" : allowed ? "granted" : "denied";
}

export function deviceAlerts(store: Store): DeviceAlerts {
  if (onDesktop() || typeof Notification === "undefined") return "unsupported";
  const permission = androidPermission ?? Notification.permission;
  if (permission === "denied") return "blocked";
  return permission === "granted" && !alertsOff(store) ? "on" : "off";
}

// Asks for leave to show notifications, then has the server push them here.
// A browser asks only during a click or key press, so nothing may be awaited
// before askToNotify. Picking a reminder does not undo switching them off.
export async function askForAlerts(store: Store): Promise<boolean> {
  if (alertsOff(store)) return false;
  let allowed = await askToNotify().catch(() => false);
  if (inTauriMobile()) {
    await readPermission().catch(() => {});
    allowed = deviceAlerts(store) === "on";
  }
  store.changed();
  if (allowed && !onDesktop()) await import("./push").then((m) => m.subscribe(store, true)).catch(() => {});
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
  if (onDesktop()) return;
  let last: string | null = null;
  const check = () => {
    const account = store.signedIn ? store.accountId : null;
    if (account === last) return;
    last = account;
    if (account && deviceAlerts(store) === "on") void import("./push").then((m) => m.subscribe(store)).catch(() => {});
  };
  const start = () => { store.subscribe(check); check(); };
  if (inTauriMobile()) void readPermission().catch(() => {}).then(start);
  else start();
}
