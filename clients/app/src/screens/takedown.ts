import { linkTargets } from "~/markdown";
import type { Store } from "~/store";
import type { Page } from "~/types";
import { confirm } from "./confirm";

// Live published pages whose links lead to `page`.
export function publishedLinkers(store: Store, page: Page) {
  const wanted = page.title.trim().toLowerCase();
  return [...store.pages.values()].filter((p) => p.id !== page.id && !p.archived_at && p.publication?.live &&
    (p.body != null ? linkTargets(p.body) : new Set((p.links || []).map((t) => t.toLowerCase()))).has(wanted));
}

// Up to three items, then a count, so a confirmation stays readable when
// dozens of pages are affected.
export function shortList(items: string[], max = 3) {
  if (items.length <= max) return items.join(", ");
  return `${items.slice(0, max).join(", ")} and ${items.length - max} more`;
}

// Asks before trashing a published page, which takes it offline. Resolves
// to the options for `store.archivePage`, or null when the user backs out.
export async function confirmArchive(store: Store, page: Page): Promise<{ confirmTakedown: boolean } | null> {
  if (!page.publication?.live) return { confirmTakedown: false };
  const linkers = publishedLinkers(store, page).map((p) => `“${p.title}”`);
  const lines = [
    `${store.publicUrl(page.publication)} stops working.`,
    linkers.length ? `Links to it from ${shortList(linkers)} turn grey.` : "",
    "Restoring it from Archived puts it back online."
  ];
  const ok = await confirm(`Delete “${page.title || "Untitled"}” and unpublish it?`, {
    body: lines.filter(Boolean).join(" "), action: "Delete and unpublish", danger: true
  });
  return ok ? { confirmTakedown: true } : null;
}
