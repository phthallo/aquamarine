import type { ExtensionHost } from "./host";
import { keptViews } from "./kept_views";
import { extensionViewsFrom } from "../ext_routes";

// Kept apart from host.ts so code that only looks a host up does not load the
// extension UI with it.
const HOSTS = new WeakMap<object, ExtensionHost>();
const WAITING = new WeakMap<object, ((host: ExtensionHost) => void)[]>();

// How long a tab or a collection whose extension may still be on its way here
// says Loading before the extension counts as off or not installed.
export const ARRIVING_MS = 15000;

// The demo's store. No extension or workflow can be added there and no
// workflow run, so nothing offers it.
const DEMO = new WeakSet<object>();
export const markDemo = (store: object) => { DEMO.add(store); };
export const inDemo = (store: object) => DEMO.has(store);

// Stores of a page that starts no extensions, such as the launcher's, so
// nothing waits for them.
const NEVER = new WeakSet<object>();
export const startNoExtensions = (store: object) => { NEVER.add(store); };

// Whether Saved never runs on this page. The demo has other extensions only.
export const neverRunsSaved = (store: object) => NEVER.has(store) || inDemo(store);

// Extensions that are parts of the app: it turns them on by itself, and no
// list of extensions has them. The index says so too, as `built_in`.
const BUILT_IN = ["highlights", "meetings"];
export const builtIn = (id: string) => BUILT_IN.includes(id);

export function hostFor(store: object): ExtensionHost | null {
  return HOSTS.get(store) || null;
}

// Whether a file can be saved here (saved_files.ts).
export const savesFiles = (store: object) => !neverRunsSaved(store) && !hostFor(store)?.turnedOff("saved");

// Runs `then` with the store's host now, or once it is made: the app makes
// it after the first screen is drawn.
export function whenHost(store: object, then: (host: ExtensionHost) => void) {
  const host = hostFor(store);
  if (host) then(host);
  else WAITING.set(store, [...(WAITING.get(store) ?? []), then]);
}

// The ids of an extension's views: the running host's, else the tabs kept
// from the extension's last run on this device.
export function viewIdsOf(store: Parameters<typeof keptViews>[0], extensionId: string): string[] {
  const running = hostFor(store)?.views().filter((v) => v.extensionId === extensionId) ?? [];
  return (running.length ? running : keptViews(store).filter((v) => v.extensionId === extensionId)).map((v) => v.id);
}

export function registerHost(store: Parameters<typeof keptViews>[0], host: ExtensionHost) {
  HOSTS.set(store, host);
  extensionViewsFrom((extensionId) => viewIdsOf(store, extensionId));
  for (const then of WAITING.get(store) ?? []) then(host);
  WAITING.delete(store);
}
