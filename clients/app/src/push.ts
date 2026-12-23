// This device's web push subscription, one per signed-in browser or phone. It
// is for the workspace opened last.
import type { Store } from "./store";
import { ApiError, type Api } from "./api";
import { inTauri } from "./platform";
import { alertsOff, deviceAlerts, PUSH_ACCOUNT } from "./push_state";

function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const text = atob(key.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

function sameKey(have: ArrayBuffer | null, want: Uint8Array) {
  if (!have || have.byteLength !== want.length) return false;
  return new Uint8Array(have).every((b, i) => b === want[i]);
}

// `ready` never resolves on a page with no worker registered.
async function worker(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator) || !(await navigator.serviceWorker.getRegistration())) return null;
  return navigator.serviceWorker.ready;
}

// The same calls as android_push.ts, through the service worker.
const browser = {
  ready: async () => !!(await worker())?.pushManager,
  async register(key: string): Promise<PushSubscriptionJSON | null> {
    const push = (await worker())!.pushManager;
    const bytes = keyBytes(key);
    let subscription = await push.getSubscription();
    if (subscription && !sameKey(subscription.options.applicationServerKey, bytes)) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ??= await push.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
    return subscription.toJSON();
  },
  async unregister() {
    const registration = await navigator.serviceWorker?.getRegistration();
    for (const shown of (await registration?.getNotifications()) ?? []) shown.close();
    await (await registration?.pushManager?.getSubscription())?.unsubscribe();
  },
  async close(ids: string[]) {
    const registration = await navigator.serviceWorker.getRegistration();
    for (const shown of (await registration?.getNotifications()) ?? []) {
      if (ids.includes(shown.tag)) shown.close();
    }
  }
};

const device = async () => (inTauri() ? import("./android_push") : browser);

// Sent again on every start: the server drops a subscription that its push
// service reported gone. When the server can't be reached it throws, and
// tries again once the device is back online. `ask`: the person just asked
// for alerts, so Android may ask which push app to use.
export async function subscribe(store: Store, ask = false) {
  try {
    await subscribeNow(store, ask);
  } catch (e) {
    if (e instanceof ApiError && e.unreachable) subscribeOnceBack(store);
    throw e;
  }
}

const waiting = new WeakSet<Store>();

function subscribeOnceBack(store: Store) {
  if (waiting.has(store)) return;
  waiting.add(store);
  // This request can fail before a sync finds the server unreachable.
  let lost = store.offline;
  const stop = store.subscribe(() => {
    lost ||= store.offline;
    if (!lost || store.offline) return;
    stop();
    waiting.delete(store);
    void subscribe(store).catch(() => {});
  });
}

const listening = new WeakSet<Store>();

// The service worker says that the browser ended or replaced the
// subscription. Until the server has a new one, syncs alert.
function watchDropped(store: Store) {
  if (listening.has(store)) return;
  listening.add(store);
  navigator.serviceWorker.addEventListener("message", (e) => {
    if ((e.data as { type?: unknown } | null)?.type !== "push-changed") return;
    // A tab on another workspace would move the subscription to its own.
    if (store.read(PUSH_ACCOUNT) !== store.accountId) return;
    store.write(PUSH_ACCOUNT, null);
    void subscribe(store).catch(() => {});
  });
}

async function subscribeNow(store: Store, ask: boolean) {
  const account = store.accountId;
  const wanted = () => store.signedIn && store.accountId === account && deviceAlerts(store) === "on";
  if (!account || !wanted()) return;
  const api = store.api;
  const push = await device();
  if (!(await push.ready()) || !wanted()) return;
  if (push === browser) watchDropped(store);
  // An older server has no such route.
  const key = await api.pushKey().catch((e) => {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  });
  if (!wanted()) return;
  if (!key) return store.write(PUSH_ACCOUNT, null);
  const subscription = await push.register(key, account, ask);
  if (!wanted()) return;
  if (!subscription) return store.write(PUSH_ACCOUNT, null);
  try {
    await api.savePushSubscription(subscription);
  } catch (e) {
    if (e instanceof ApiError && e.status === 422) store.write(PUSH_ACCOUNT, null);
    throw e;
  }
  // Switched off or signed out while the server was answering.
  if (!store.signedIn || alertsOff(store)) return unsubscribe(store, api);
  if (!wanted()) return;
  store.write(PUSH_ACCOUNT, account);
  closeRead(store);
}

export async function unsubscribe(store: Store, api: Api) {
  store.write(PUSH_ACCOUNT, null);
  await Promise.allSettled([device().then((d) => d.unregister()), api.deletePushSubscription()]);
}

const watched = new WeakSet<Store>();

// Closes a shown notification once its record is read, here or elsewhere, or
// deleted.
export function closeRead(store: Store) {
  if (watched.has(store)) return;
  watched.add(store);
  let last = -1;
  const check = () => {
    const read = [...store.notifications.values()].filter((n) => n.read_at).map((n) => n.id);
    const ids = [...read, ...store.deletedNotifications];
    if (ids.length === last) return;
    last = ids.length;
    void device().then((d) => d.close(ids)).catch(() => {});
  };
  store.subscribe(check);
  check();
}
