// What the host gives the app beyond the webview. Inside Tauri the plugins
// do it; in a plain browser (tests, vite dev) the nearest thing does, or
// nothing.

declare global {
  interface Window { __TAURI_INTERNALS__?: unknown }
}

export const inTauri = () => typeof window !== "undefined" && !!window.__TAURI_INTERNALS__;

// A browser keeps reload, print, new window and the tab keys for itself, so
// the app binds Mod+R, P, N, T, W, Tab and the digits only on the desktop.
export const desktopKeys = inTauri;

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

// Shows a system notification when leave was given; nothing otherwise.
export async function systemNotify(title: string, body?: string) {
  if (inTauri()) {
    const { isPermissionGranted, sendNotification } = await import("@tauri-apps/plugin-notification");
    if (await isPermissionGranted()) sendNotification({ title, ...(body !== undefined && { body }) });
    return;
  }
  if (typeof Notification !== "undefined" && Notification.permission === "granted") new Notification(title, body === undefined ? {} : { body });
}

// Leaves the app for another page of the server.
export function navigateTo(url: string) {
  location.assign(url);
}

// Reloads the app's webview. Open pages save on the way out (pagehide).
export function reloadApp() {
  location.reload();
}

// Hands the person a file to keep: a save dialog in Tauri, a download in a
// browser. Resolves false when the dialog was dismissed.
export async function saveFile(filename: string, bytes: Uint8Array, type: string): Promise<boolean> {
  if (inTauri()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({ defaultPath: filename, title: "Save export" });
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
}

// The folder access, or null in a browser.
export function localFs(): LocalFs | null {
  if (!inTauri()) return null;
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
