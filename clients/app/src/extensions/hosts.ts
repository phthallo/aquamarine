import type { ExtensionHost } from "./host";

// Kept apart from host.ts so code that only looks a host up does not load the
// extension UI with it.
const HOSTS = new WeakMap<object, ExtensionHost>();
const WAITING = new WeakMap<object, ((host: ExtensionHost) => void)[]>();

export function hostFor(store: object): ExtensionHost | null {
  return HOSTS.get(store) || null;
}

// Runs `then` with the store's host now, or once it is made: the app makes
// it after the first screen is drawn.
export function whenHost(store: object, then: (host: ExtensionHost) => void) {
  const host = hostFor(store);
  if (host) then(host);
  else WAITING.set(store, [...(WAITING.get(store) ?? []), then]);
}

export function registerHost(store: object, host: ExtensionHost) {
  HOSTS.set(store, host);
  for (const then of WAITING.get(store) ?? []) then(host);
  WAITING.delete(store);
}
