import type { Store } from "./store";
import { inTauri } from "./platform";

// How long Quit waits for a save before it ends the desktop app anyway.
const CLOSE_WAIT_MS = 3000;

// Saves the store's newest state when the app is closed, reloaded or hidden.
// A sealed save is asynchronous, so the browser is asked to hold the page
// ("leave site?") while one is running, and the desktop window waits for it.
// Resolves to a function that removes the listeners.
export async function saveOnClose(store: Store): Promise<() => void> {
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
  let unlistenQuit = () => {};
  if (inTauri()) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const { listen } = await import("@tauri-apps/api/event");
    const saved = async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([store.saveNow(), new Promise((r) => { timer = setTimeout(r, CLOSE_WAIT_MS); })]);
      clearTimeout(timer);
    };
    // Closing hides the window to the tray (src-tauri/src/lib.rs) and the
    // app keeps running, so the window must not be destroyed here.
    unlisten = await getCurrentWindow().onCloseRequested(async (event) => {
      event.preventDefault();
      await saved();
    });
    // The tray's Quit: destroying the last window ends the app.
    unlistenQuit = await listen("quit-requested", async () => {
      await saved();
      await getCurrentWindow().destroy();
    });
  }
  return () => {
    window.removeEventListener("beforeunload", prompt ? leaving : save);
    window.removeEventListener("pagehide", save);
    document.removeEventListener("visibilitychange", hidden);
    unlisten();
    unlistenQuit();
  };
}
