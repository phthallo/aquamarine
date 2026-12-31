// The tabs each extension registered when it last ran on this device, kept
// under `ext_views:<account>` so the sidebar and tab titles draw before the
// extension host has loaded and the extension's code has run again. Only
// names and icons are kept: no code runs from here. Kept apart from host.ts
// so the app's first screen does not load the host with it.
import type { ViewEntry } from "./host";
import { VIEW_ICONS } from "../screens/nav";

interface Storage { accountId: string | null; read(key: string): string | null; copyKey?(part: "own_collections"): string }

export const keptViewsKey = (account: string | null) => `ext_views:${account}`;

function list(store: Storage, key: string): unknown[] {
  try {
    const value = JSON.parse(store.read(key) ?? "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

const isEntry = (v: any): v is ViewEntry =>
  !!v && typeof v === "object" && typeof v.extensionId === "string" && typeof v.id === "string" && typeof v.name === "string" && typeof v.icon === "string";

const isListing = (l: any): l is NonNullable<ViewEntry["listing"]> =>
  !!l && typeof l === "object" && typeof l.collection === "string" && typeof l.name === "string" && typeof l.icon === "string"
  && (l.form === undefined || (typeof l.form?.singular === "string" && typeof l.form.path === "string"));

// An own collection (own.ts): made without an extension, so none is installed
// and no setting turns it on.
export const isOwn = (extensionId: string) => extensionId.startsWith("own-");
export const OWN_VIEW = "list";
export const ownView = (c: { id: string; name: string; icon: string }): ViewEntry => {
  const icon = Object.hasOwn(VIEW_ICONS, c.icon) ? c.icon : "box";
  return { extensionId: c.id, id: OWN_VIEW, name: c.name, icon, wide: true, listing: { collection: "records", name: c.name, icon } };
};

// The kept tabs, own collections last.
export const keptViews = (store: Storage): ViewEntry[] =>
  [...keptExtensionViews(store), ...(list(store, store.copyKey?.("own_collections") ?? "") as Parameters<typeof ownView>[0][]).map(ownView)];

// The kept tabs of extensions still installed and turned on here.
export function keptExtensionViews(store: Storage): ViewEntry[] {
  const account = store.accountId;
  const enabled = list(store, `ext_enabled:${account}`);
  const installed = list(store, `ext_installed:${account}`);
  return list(store, keptViewsKey(account)).filter(isEntry)
    .filter((v) => enabled.includes(v.extensionId) && installed.includes(v.extensionId))
    .map(({ extensionId, id, name, icon, wide, listing, within }) => ({ extensionId, id, name, icon, wide: wide === true, ...(typeof within === "string" && { within }), ...(isListing(listing) && { listing }) }));
}

export function keptView(store: Storage, extensionId: string, viewId: string): ViewEntry | null {
  return keptViews(store).find((v) => v.extensionId === extensionId && v.id === viewId) ?? null;
}
