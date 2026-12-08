import type { Store } from "./store";
import { inTauri } from "./platform";

// How long closing the desktop window waits for a save before it closes anyway.
const CLOSE_WAIT_MS = 3000;

// Saves the store's newest state when the app is closed, reloaded or hidden.
// A sealed save is asynchronous, so the browser is asked to hold the page
// ("leave site?") while one is running, and the desktop window waits for it.
// Changes still not kept on this device after that wait (Store.unsaved: a
// save that did not finish, writes it could not seal, capture messages held
// in memory) are lost on closing, so the desktop window asks `closeAnyway`
// first and stays open unless it answers true.
// Deletes waiting out their Undo window are sent only once the page is
// really going (pagehide, the desktop window closing): a hidden page, or
// one whose "leave site?" is answered with stay, can still undo them.
// Resolves to a function that removes the listeners.
export async function saveOnClose(store: Store, closeAnyway: () => Promise<boolean> = async () => false): Promise<() => void> {
  const save = () => { void store.saveNow(); };
  const gone = () => { void store.saveNow(true); };
  const hidden = () => { if (document.hidden) save(); };
  const leaving = (e: BeforeUnloadEvent) => {
    save();
    if (store.unsaved) e.preventDefault();
  };
  // The desktop window waits on its close request instead; a reload there
  // saves without asking.
  const prompt = !inTauri();
  window.addEventListener("beforeunload", prompt ? leaving : save);
  window.addEventListener("pagehide", gone);
  document.addEventListener("visibilitychange", hidden);
  let unlisten = () => {};
  if (inTauri()) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const win = getCurrentWindow();
    let asking = false;
    // The window is destroyed once this handler returns, unless it calls preventDefault.
    unlisten = await win.onCloseRequested(async (e) => {
      // Another close while the question is open waits for that answer.
      if (asking) { e.preventDefault(); return; }
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([store.saveNow(true), new Promise((r) => { timer = setTimeout(r, CLOSE_WAIT_MS); })]);
      clearTimeout(timer);
      if (!store.unsaved) return;
      asking = true;
      try {
        await win.setFocus().catch(() => {});
        if (!(await closeAnyway())) e.preventDefault();
      } finally {
        asking = false;
      }
    });
  }
  return () => {
    window.removeEventListener("beforeunload", prompt ? leaving : save);
    window.removeEventListener("pagehide", gone);
    document.removeEventListener("visibilitychange", hidden);
    unlisten();
  };
}
