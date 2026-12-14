import type { Store } from "~/store";
import { noteTitle } from "~/format";
import type { Page } from "~/types";
import { confirm } from "./confirm";
import { ApiError } from "~/api";
import { attempt } from "~/notify";

// Live published pages whose links lead to `page`.
export function publishedLinkers(store: Store, page: Page) {
  return store.backlinksOf(page).filter((p) => !p.archived_at && p.publication?.live);
}

// Up to three items, then a count, so a confirmation stays readable when
// dozens of pages are affected.
export function shortList(items: string[], max = 3) {
  if (items.length <= max) return items.join(", ");
  return `${items.slice(0, max).join(", ")} and ${items.length - max} more`;
}

// Asks before archiving a published page, which takes it offline. Resolves
// to the options for `store.archivePage`, or null when the user backs out.
export async function confirmArchive(store: Store, page: Page): Promise<{ confirmTakedown: boolean } | null> {
  if (!page.publication?.live) return { confirmTakedown: false };
  const linkers = publishedLinkers(store, page).map((p) => `“${noteTitle(p)}”`);
  const lines = [
    `${store.publicUrl(page.publication)} stops working.`,
    linkers.length ? `Links to it from ${shortList(linkers)} turn grey.` : "",
    "Restoring it from Archived puts it back online."
  ];
  const ok = await confirm(`Archive “${noteTitle(page)}” and unpublish it?`, {
    body: lines.filter(Boolean).join(" "), action: "Archive and unpublish", danger: true
  });
  return ok ? { confirmTakedown: true } : null;
}

// Asks, naming the published pages that go offline, then deletes the open
// workspace. Typing its name confirms.
export async function deleteWorkspace(store: Store) {
  const offline = (urls: string[]) =>
    `${urls.length === 1 ? "1 published page goes" : `${urls.length} published pages go`} offline permanently: ${shortList(urls)}.`;
  const shown = [...store.pages.values()].filter((p) => p.publication?.live).map((p) => store.publicUrl(p.publication!));
  const title = `Delete the workspace "${store.workspaceName}" and everything in it for every member?`;
  const typed = store.workspaceName.trim() || undefined;
  if (!(await confirm(title, { body: shown.length ? offline(shown) : undefined, action: "Delete workspace", danger: true, typed }))) return;
  await attempt(async () => {
    try {
      await store.deleteWorkspace();
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e;
      // The local page list can be partial; the server names every live page.
      const urls: string[] = (e.data?.publications || []).map((p: { url: string }) => p.url);
      if (urls.some((u) => !shown.includes(u)) &&
        !(await confirm(title, { body: offline(urls), action: "Delete workspace", danger: true }))) return;
      await store.deleteWorkspace(true);
    }
  });
}
