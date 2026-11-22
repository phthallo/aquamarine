import type { ExtensionHost } from "./host";

// Kept apart from host.ts so code that only looks a host up does not load the
// extension UI with it.
const HOSTS = new WeakMap<object, ExtensionHost>();

export function hostFor(store: object): ExtensionHost | null {
  return HOSTS.get(store) || null;
}

export function registerHost(store: object, host: ExtensionHost) {
  HOSTS.set(store, host);
}
