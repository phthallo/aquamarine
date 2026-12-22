// The Android side of push.ts: DevicePush.kt registers with the phone's push
// service and shows what arrives, with the app closed too. Signing out or
// switching workspace takes its notifications off the phone.
import type { Store } from "./store";
import { deviceAlerts, PUSH_ACCOUNT, readPermission } from "./push_state";

type Message =
  // `ask`: the person just asked for alerts, so a choice between push apps may show.
  | { do: "register"; key: string; account: string; ask: boolean }
  | { do: "unregister" }
  | { do: "clear" }
  | { do: "read"; ids: string[] };
type Answer = { endpoint?: string; keys?: Record<string, string> };

// Longer than choosing a push app takes.
const ANSWER_WAIT = 60_000;

const send = (message: Message) => window.aquamarinePush?.postMessage(JSON.stringify(message));

let answer: ((sent: PushSubscriptionJSON | null) => void) | null = null;
let endpoint: string | undefined;

export const ready = async () => !!window.aquamarinePush;

// Null when no push service on this phone takes it.
export function register(key: string, account: string, ask: boolean): Promise<PushSubscriptionJSON | null> {
  answer?.(null);
  return new Promise((resolve) => {
    const done = (sent: PushSubscriptionJSON | null) => {
      clearTimeout(timer);
      if (answer === done) answer = null;
      resolve(sent);
    };
    const timer = setTimeout(done, ANSWER_WAIT, null);
    answer = done;
    send({ do: "register", key, account, ask });
  });
}

export async function unregister() {
  send({ do: "unregister" });
  answer?.(null);
}

export function closeRead(store: Store) {
  send({ do: "read", ids: [...store.notifications.values()].filter((n) => n.read_at).map((n) => n.id) });
}

export function watchDevicePush(store: Store) {
  const push = window.aquamarinePush;
  if (!push) return;
  const subscribe = () => void import("./push").then((m) => m.subscribe(store)).catch(() => {});

  push.onmessage = ({ data }) => {
    const sent = JSON.parse(data) as Answer;
    const changed = sent.endpoint !== endpoint;
    endpoint = sent.endpoint;
    if (answer) return answer(sent.endpoint ? sent : null);
    // The push service replaced the endpoint, gave it after the wait, or
    // ended the registration.
    if (!sent.endpoint) store.write(PUSH_ACCOUNT, null);
    else if (changed) subscribe();
  };

  const workspace = () => (store.signedIn ? store.accountId : null);
  // Unset when the app starts signed out, so that the first check unregisters.
  let current: string | null | undefined = workspace() ?? undefined;
  const check = () => {
    if (workspace() === current) return;
    current = workspace();
    // Until the new workspace's subscription is accepted, its syncs alert.
    if (current !== null) store.write(PUSH_ACCOUNT, null);
    send({ do: current === null ? "unregister" : "clear" });
  };
  store.subscribe(check);
  check();

  void import("./push").then((m) => m.closeRead(store));

  // The permission can change in Android's settings while the app is hidden.
  const look = async () => {
    const before = deviceAlerts(store);
    await readPermission();
    const now = deviceAlerts(store);
    if (now === before) return;
    store.changed();
    if (now === "on") subscribe();
    else if (store.read(PUSH_ACCOUNT) != null) await import("./push").then((m) => m.unsubscribe(store, store.api));
  };
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void look().catch(() => {}); });
}
