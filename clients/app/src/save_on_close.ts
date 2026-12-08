import type { Store } from "./store";
import { inTauri } from "./platform";

// How long closing the desktop window waits for a save before it closes anyway.
const CLOSE_WAIT_MS = 3000;

// Saves the store's newest state when the app is closed, reloaded or hidden.
// A sealed save is asynchronous, so the browser is asked to hold the page
// ("leave site?") while one is running, and the desktop window waits for it.
// Writes this device could not keep (Store.withheld) are lost on closing,
// so the desktop window asks `closeAnyway` first and stays open unless it
// answers true.
// Resolves to a function that removes the listeners.
export async function saveOnClose(store: Store, closeAnyway: () => Promise<boolean> = async () => false): Promise<() => void> {
  const save = () => { void store.saveNow(); };
  const hidden = () => { if (document.hidden) save(); };
  const leaving = (e: BeforeUnloadEvent) => {
    save();
    if (store.unsaved) e.preventDefault();
  };
  // The desktop window waits on its close request instead; a reload there
  // saves without asking.
  const prompt = !inTauri();
  window.addEventListener("beforeunload", prompt ? leaving : save);
  window.addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", hidden);
  let unlisten = () => {};
  if (inTauri()) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    // The window is destroyed once this handler returns, unless it calls preventDefault.
    unlisten = await getCurrentWindow().onCloseRequested(async (e) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([store.saveNow(), new Promise((r) => { timer = setTimeout(r, CLOSE_WAIT_MS); })]);
      clearTimeout(timer);
      if (store.withheld && !(await closeAnyway())) e.preventDefault();
    });
  }
  return () => {
    window.removeEventListener("beforeunload", prompt ? leaving : save);
    window.removeEventListener("pagehide", save);
    document.removeEventListener("visibilitychange", hidden);
    unlisten();
  };
}
