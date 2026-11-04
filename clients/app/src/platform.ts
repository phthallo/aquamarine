// What the host gives the app beyond the webview. Inside Tauri the plugins
// do it; in a plain browser (tests, vite dev) the nearest thing does, or
// nothing.

declare global {
  interface Window { __TAURI_INTERNALS__?: unknown }
}

const inTauri = () => !!window.__TAURI_INTERNALS__;

// Opens a link in the system browser.
export async function openExternal(url: string) {
  if (inTauri()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener");
  }
}

export interface DirEntry {
  name: string;
  isDirectory: boolean;
}

// Access to a folder on disk for the local vault. Every method takes
// absolute paths.
export interface LocalFs {
  readText(path: string): Promise<string>;
  writeText(path: string, text: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  readDir(path: string): Promise<DirEntry[]>;
  remove(path: string): Promise<void>;
  // Calls `fn` after the folder changes settle. Returns the unwatch.
  watch?(path: string, fn: () => void): () => void;
  pickFolder?(): Promise<string | null>;
}

// The folder access, or null in a browser.
export function localFs(): LocalFs | null {
  if (!inTauri()) return null;
  const fs = () => import("@tauri-apps/plugin-fs");
  return {
    readText: async (path) => (await fs()).readTextFile(path),
    writeText: async (path, text) => (await fs()).writeTextFile(path, text),
    mkdir: async (path) => { const m = await fs(); if (!(await m.exists(path))) await m.mkdir(path, { recursive: true }); },
    readDir: async (path) => (await fs()).readDir(path),
    remove: async (path) => { const m = await fs(); if (await m.exists(path)) await m.remove(path); },
    watch: (path, fn) => {
      let stop: (() => void) | null = null;
      let gone = false;
      fs().then((m) => m.watch(path, fn, { recursive: true, delayMs: 1500 })).then((un) => { if (gone) un(); else stop = un; }).catch(() => {});
      return () => { gone = true; stop?.(); };
    },
    pickFolder: async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      return open({ directory: true, multiple: false, title: "Choose the vault folder" });
    }
  };
}
