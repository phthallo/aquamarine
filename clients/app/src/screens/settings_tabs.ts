import type { Store } from "../store";
import { confirm, confirmLeave } from "./confirm";

// The parts of Settings the shell needs at startup. The Settings screen
// itself loads on demand (routes.ts), so it stays out of the startup bundle
// (script/bundle-size.mjs).

export const SETTINGS_GROUPS = [
  { name: "You", tabs: ["General", "Appearance", "Workday"] },
  { name: "AI", tabs: ["Behaviour", "Models and tools", "History"] },
  { name: "Workspace", tabs: ["Workspace", "Tags", "Integrations", "Extensions", "Data"] },
  { name: "Account", tabs: ["Sign-in and devices", "Encryption", "About"] }
] as const;
export type SettingsTab = (typeof SETTINGS_GROUPS)[number]["tabs"][number];
export const SETTINGS_TABS: readonly SettingsTab[] = SETTINGS_GROUPS.flatMap((g) => g.tabs);
// The tab's name in a route and in an element id.
export const settingsTabSlug = (tab: string) => tab.toLowerCase().replace(/ /g, "-");

export async function confirmSignOut(store: Store) {
  const ok = store.pending || (await store.filesLostBySignOut()) ? await confirmLeave(store, "Sign out") : await confirm("Sign out of this device?", { action: "Sign out", danger: true });
  if (ok) store.signOut();
}
