// What the service worker does with a push and with a click on the
// notification it showed.
import { PAGE } from "./strategy";

export interface Shown { title: string; options: NotificationOptions }

// Browsers drop the subscription of a worker that shows nothing for a push,
// so one that can't be read still shows a title.
export function shownFor(data: { json(): unknown } | null): Shown {
  let sent: { id?: unknown; title?: unknown; body?: unknown; path?: unknown };
  try {
    sent = (data?.json() ?? {}) as typeof sent;
  } catch {
    sent = {};
  }
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  const [id, body] = [text(sent.id), text(sent.body)];
  return {
    title: text(sent.title) ?? "Aquamarine",
    options: { icon: "/icon.png", data: { path: text(sent.path) ?? null }, ...(id && { tag: id, renotify: true }), ...(body && { body }) }
  };
}

// `path` as an address on this origin, or null when it leads anywhere else.
export function pathHere(path: unknown, origin: string): string | null {
  if (typeof path !== "string" || !path.startsWith("/")) return null;
  try {
    const url = new URL(path, origin);
    return url.origin === origin ? url.pathname + url.search : null;
  } catch {
    return null;
  }
}

export interface Windows {
  matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<readonly AppWindow[]>;
  openWindow(url: string): Promise<unknown>;
}
export interface AppWindow {
  url: string;
  focus(): Promise<unknown>;
  postMessage(message: unknown): void;
}

// Shows `path` in a window that has its workspace open, or in a new one.
// A browser allows focus and openWindow only shortly after the click.
export async function openClicked(path: unknown, windows: Windows, origin: string) {
  const here = pathHere(path, origin);
  const account = /^\/([^/]+)\/./.exec(here ?? "")?.[1];
  const open = await windows.matchAll({ type: "window", includeUncontrolled: true });
  const app = open.find((w) => {
    const named = PAGE.exec(new URL(w.url).pathname)?.[1];
    return named && (!account || named === account);
  });
  if (app) {
    try {
      await app.focus();
      if (account) app.postMessage({ type: "open-notification", path: here });
      return;
    } catch { /* the window closed or the browser refused */ }
  }
  await windows.openWindow(account ? `/${account}/app?notification=${encodeURIComponent(here!)}` : "/app");
}
