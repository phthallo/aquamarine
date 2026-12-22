// What the host gives the app beyond the webview. Inside Tauri the plugins
// do it; in a plain browser (tests, vite dev) the nearest thing does, or
// nothing.
import { takeOverWaitingWorker } from "./offline_shell";

declare global {
  interface Window { __TAURI_INTERNALS__?: unknown }
}

export const inTauri = () => typeof window !== "undefined" && !!window.__TAURI_INTERNALS__;

// The Android app: Tauri without the desktop's tray or shortcuts, and with
// its own folder access (`androidFs`).
export const inTauriMobile = () => inTauri() && /Android/.test(navigator.userAgent);

// Which build this is, sent with each request so the server can count
// active people by platform.
export const clientKind = (): "web" | "desktop" | "android" =>
  inTauriMobile() ? "android" : inTauri() ? "desktop" : "web";

// A browser keeps reload, print, new window and the tab keys for itself, so
// the app binds Mod+R, P, N, T, W, Tab and the digits only on the desktop.
export const desktopKeys = () => inTauri() && !inTauriMobile();

// Opens a link in the system browser. Links come from notes and extensions,
// and the system opener would hand any other scheme (file:, a custom app
// scheme) to whichever program is registered for it.
export async function openExternal(url: string) {
  if (!/^(https?|mailto|tel):/i.test(url.trim())) throw new Error("Only web, email and phone links can be opened.");
  if (inTauri()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener");
  }
}

// Asks once for leave to show system notifications. A browser asks only
// from a click or key press, so call it from one.
export async function askToNotify(): Promise<boolean> {
  if (inTauri()) {
    const { isPermissionGranted, requestPermission } = await import("@tauri-apps/plugin-notification");
    return (await isPermissionGranted()) || (await requestPermission()) === "granted";
  }
  if (typeof Notification === "undefined") return false;
  if (Notification.permission === "default") await Notification.requestPermission();
  return Notification.permission === "granted";
}

// Sent on window with a notification's server path when the member clicks
// its system notification; the shell opens that path.
export const OPEN_NOTIFICATION = "aquamarine-open-notification";

let clicks: Promise<void> | null = null;

// The desktop plugin reports clicks only on notifications sent while a
// listener exists, so this resolves before the first one is sent. When it
// can't listen, notifications still show, and the next one tries again.
function listenForClicks() {
  return clicks ??= (async () => {
    const { onAction } = await import("@tauri-apps/plugin-notification");
    await onAction((event) => {
      // Typed as the notification's options, but the plugin sends the action
      // with the notification inside it.
      const { actionId, notification } = event as { actionId?: string; notification?: { extra?: Record<string, unknown> } };
      if (actionId === "tap") void openFromDesktop(notification?.extra?.path).catch(() => {});
    });
  })().catch(() => { clicks = null; });
}

// The window may be hidden in the tray or minimized, and on Linux focusing
// it does nothing while it is either.
async function openFromDesktop(path: unknown) {
  if (typeof path === "string") window.dispatchEvent(new CustomEvent(OPEN_NOTIFICATION, { detail: path }));
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const main = getCurrentWindow();
  await main.show();
  await main.unminimize();
  await main.setFocus();
}

// Shows a system notification when leave was given; nothing otherwise.
// Clicking it brings the app to the front and opens `path`. `id` is the
// notification record's.
export async function systemNotify(title: string, body?: string, path?: string | null, id?: string) {
  // DevicePush.kt shows it as it shows a push.
  if (window.aquamarinePush) return window.aquamarinePush.postMessage(JSON.stringify({ do: "show", id, title, body, path }));
  if (inTauri()) {
    const { isPermissionGranted, sendNotification } = await import("@tauri-apps/plugin-notification");
    if (!(await isPermissionGranted())) return;
    if (!inTauriMobile()) await listenForClicks();
    sendNotification({ title, ...(body !== undefined && { body }), ...(path && { extra: { path } }) });
    return;
  }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const shown = new Notification(title, body === undefined ? {} : { body });
  shown.onclick = () => {
    window.focus();
    shown.close();
    if (path) window.dispatchEvent(new CustomEvent(OPEN_NOTIFICATION, { detail: path }));
  };
}

// Leaves the app for another page of the server.
export function navigateTo(url: string) {
  location.assign(url);
}

// Reloads the app's webview. Open pages save on the way out (pagehide). In
// a browser, a new build's waiting service worker takes over first.
export function reloadApp() {
  void takeOverWaitingWorker().finally(() => location.reload());
}

// Hands the person a file to keep: a save dialog in Tauri, a download in a
// browser. Resolves false when the dialog was dismissed.
export async function saveFile(filename: string, bytes: Uint8Array, type: string): Promise<boolean> {
  if (inTauri()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    // Android's save dialog takes MIME types as filter "extensions"; without
    // one it creates the document with the type */*.
    const filters = inTauriMobile() ? { filters: [{ name: filename, extensions: [type] }] } : {};
    const path = await save({ defaultPath: filename, title: "Save export", ...filters });
    if (!path) return false;
    const { writeFile } = await import("@tauri-apps/plugin-fs");
    await writeFile(path, bytes);
    return true;
  }
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

export interface DirEntry {
  name: string;
  isDirectory: boolean;
  // The entry itself is a symbolic link.
  isSymlink?: boolean;
}

// Access to a folder on disk for the workspace folder. Every method takes
// absolute paths.
export interface LocalFs {
  readText(path: string): Promise<string>;
  // `mode`: the permission bits a file made by this write gets (unix).
  writeText(path: string, text: string, mode?: number): Promise<void>;
  // A file's permission bits; null where the platform has none.
  mode?(path: string): Promise<number | null>;
  writeBytes?(path: string, bytes: Uint8Array): Promise<void>;
  mkdir(path: string): Promise<void>;
  readDir(path: string): Promise<DirEntry[]>;
  remove(path: string): Promise<void>;
  // Replaces `to` with `from` in one step; both in the same folder.
  rename?(from: string, to: string): Promise<void>;
  // Calls `fn` after the folder changes settle. `status` gets the error when
  // the watcher fails to start (it is retried) and null once it runs.
  // Returns the unwatch.
  watch?(path: string, fn: () => void, status?: (error: string | null) => void): () => void;
  // `contents`: allow what is in the folder too, not only list it. A folder
  // picked to make the workspace folder in needs only the list.
  pickFolder?(title?: string, contents?: boolean): Promise<string | null>;
  // Makes the folder `name` in a picked `parent` and allows only it.
  createFolder?(parent: string, name: string): Promise<string>;
  // Keeps a picked folder allowed after a restart, or stops doing so.
  keepFolder?(path: string): Promise<void>;
  forgetFolder?(path: string): Promise<void>;
  // Shows the folder in the system file manager.
  openFolder?(path: string): Promise<void>;
  homeDir?(): Promise<string>;
  // A short name for the folder to show in place of its path.
  label?(path: string): string;
  // A workspace may go without a folder, keeping its notes on the server only.
  optional?: boolean;
}

// The folder access, or null in a browser.
export function localFs(): LocalFs | null {
  if (!inTauri()) return null;
  if (inTauriMobile()) return androidFs();
  const fs = () => import("@tauri-apps/plugin-fs");
  return {
    readText: async (path) => (await fs()).readTextFile(path),
    writeText: async (path, text, mode) => (await fs()).writeTextFile(path, text, mode == null ? undefined : { mode }),
    // Needs the fs plugin's stat permission (`fs:allow-stat` in
    // capabilities/default.json); where it is refused the mode is not kept.
    mode: async (path) => {
      const mode = (await (await fs()).stat(path)).mode;
      return mode == null ? null : mode & 0o7777;
    },
    writeBytes: async (path, bytes) => (await fs()).writeFile(path, bytes),
    mkdir: async (path) => { const m = await fs(); if (!(await m.exists(path))) await m.mkdir(path, { recursive: true }); },
    readDir: async (path) => (await fs()).readDir(path),
    remove: async (path) => { const m = await fs(); if (await m.exists(path)) await m.remove(path); },
    rename: async (from, to) => (await fs()).rename(from, to),
    watch: (path, fn, status) => {
      let stop: (() => void) | null = null;
      let gone = false;
      let retry: ReturnType<typeof setTimeout> | null = null;
      const start = (attempt: number) => {
        fs().then((m) => m.watch(path, fn, { recursive: true, delayMs: 1500 })).then(
          (un) => { if (gone) un(); else { stop = un; status?.(null); } },
          (e) => {
            if (gone) return;
            status?.(`Can't watch the folder for changes: ${(e as Error)?.message || String(e)}`);
            retry = setTimeout(() => start(attempt + 1), Math.min(5000 * 2 ** attempt, 300_000));
          }
        );
      };
      start(0);
      return () => { gone = true; if (retry) clearTimeout(retry); stop?.(); };
    },
    pickFolder: async (title = "Choose the workspace folder", contents = true) => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      // The pick grants the app this folder, and with `contents` everything
      // in it, until the app quits; nothing else on disk.
      return open({ directory: true, multiple: false, recursive: contents, title });
    },
    createFolder: async (parent, name) => {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<string>("create_workspace_folder", { parent, name });
    },
    keepFolder: async (path) => {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("keep_workspace_folder", { path });
    },
    forgetFolder: async (path) => {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("forget_workspace_folder", { path });
    },
    openFolder: async (path) => {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("open_workspace_folder", { path });
    },
    homeDir: async () => (await import("@tauri-apps/api/path")).homeDir()
  };
}

// The Android app's workspace folder is a folder picked with the system
// folder picker, named by a tree URI rather than a path. A path here is
// "saf:" + the encoded tree URI, then "/" and the path inside the tree, so
// the workspace folder code can join and split it like any other path.
const SAF = "saf:";

function treePath(path: string) {
  if (!path.startsWith(SAF)) throw new Error("Not a folder picked on this phone.");
  const rest = path.slice(SAF.length);
  const cut = rest.indexOf("/");
  return { tree: decodeURIComponent(cut < 0 ? rest : rest.slice(0, cut)), path: cut < 0 ? "" : rest.slice(cut + 1) };
}

function androidFs(): LocalFs {
  const op = async <T = void>(args: Record<string, unknown>) => {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<T>("workspace_folder_op", { op: args });
  };
  const at = (op: string, path: string) => ({ op, ...treePath(path) });
  return {
    optional: true,
    readText: (path) => op<string>(at("read", path)),
    writeText: (path, text) => op({ ...at("write", path), text }),
    writeBytes: (path, bytes) => op({ ...at("write", path), bytes: Array.from(bytes) }),
    mkdir: (path) => op(at("mkdir", path)),
    readDir: (path) => op<DirEntry[]>(at("list", path)),
    remove: (path) => op(at("remove", path)),
    rename: async (from, to) => {
      const a = treePath(from), b = treePath(to);
      if (a.tree !== b.tree) throw new Error("A rename stays in one folder.");
      await op({ op: "rename", tree: a.tree, from: a.path, to: b.path });
    },
    // The system tells an app nothing about changes other apps make, and
    // they happen while this app is in the background, so the folder is
    // checked each time the app comes back.
    watch: (_path, fn, status) => {
      const back = () => { if (!document.hidden) fn(); };
      document.addEventListener("visibilitychange", back);
      status?.(null);
      return () => document.removeEventListener("visibilitychange", back);
    },
    // The system picker allows the whole tree, so `contents` changes nothing.
    pickFolder: async () => {
      const tree = await op<string | null>({ op: "pick" });
      return tree ? SAF + encodeURIComponent(tree) : null;
    },
    createFolder: async (parent, name) => {
      const path = `${parent.replace(/\/+$/, "")}/${name}`;
      await op(at("mkdir", path));
      return path;
    },
    keepFolder: async (path) => op({ op: "keep", tree: treePath(path).tree }),
    // No forgetFolder: workspaces made inside one picked folder share its
    // access, so releasing it for one would cut off the others.
    openFolder: (path) => op(at("open", path)),
    // "primary:Documents/Notes" in the tree URI shows as "Documents/Notes".
    label: (path) => {
      const { tree, path: inner } = treePath(path);
      const id = decodeURIComponent(tree.slice(tree.lastIndexOf("/tree/") + "/tree/".length));
      const base = id.slice(id.indexOf(":") + 1) || id;
      return [base, inner].filter(Boolean).join("/");
    }
  };
}
