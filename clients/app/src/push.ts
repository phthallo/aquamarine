// This browser's web push subscription, one per signed-in browser. It is for
// the workspace opened last.
import type { Store } from "./store";
import { ApiError, type Api } from "./api";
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

// Sent again on every start: the server drops a subscription that its push
// service reported gone. Throws when the server can't be reached.
export async function subscribe(store: Store) {
  const account = store.accountId;
  const wanted = () => store.signedIn && store.accountId === account && deviceAlerts(store) === "on";
  if (!account || !wanted()) return;
  const api = store.api;
  const push = (await worker())?.pushManager;
  if (!push || !wanted()) return;
  // An older server has no such route.
  const key = await api.pushKey().catch((e) => {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  });
  if (!wanted()) return;
  if (!key) return store.write(PUSH_ACCOUNT, null);
  const bytes = keyBytes(key);
  let subscription = await push.getSubscription();
  if (subscription && !sameKey(subscription.options.applicationServerKey, bytes)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await push.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  if (!wanted()) return;
  try {
    await api.savePushSubscription(subscription.toJSON());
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
  const browser = async () => {
    const registration = await navigator.serviceWorker?.getRegistration();
    for (const shown of (await registration?.getNotifications()) ?? []) shown.close();
    await (await registration?.pushManager?.getSubscription())?.unsubscribe();
  };
  await Promise.allSettled([browser(), api.deletePushSubscription()]);
}

const watched = new WeakSet<Store>();

// Closes a shown notification once its record is read, here or elsewhere.
function closeRead(store: Store) {
  if (watched.has(store)) return;
  watched.add(store);
  let last = -1;
  const check = () => {
    const read = [...store.notifications.values()].filter((n) => n.read_at).length;
    if (read === last) return;
    last = read;
    void navigator.serviceWorker.getRegistration().then(async (registration) => {
      for (const shown of (await registration?.getNotifications()) ?? []) {
        if (store.notifications.get(shown.tag)?.read_at) shown.close();
      }
    }).catch(() => {});
  };
  store.subscribe(check);
  check();
}
