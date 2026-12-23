import type { Store } from "./store";
import { inTauri } from "./platform";

// How long Quit waits for a save before it ends the desktop app anyway.
const CLOSE_WAIT_MS = 3000;

// Saves the store's newest state when the app is closed, reloaded or hidden.
// A sealed save is asynchronous, so the browser is asked to hold the page
// ("leave site?") while one is running, and the desktop window waits for it.
// Changes still not kept on this device after that wait (Store.losesOnClose:
// a save that did not finish, writes it could not seal, capture messages
// held in memory, files not uploaded) are lost on quitting, so the desktop
// app's Quit asks `closeAnyway` first and stays open unless it answers true.
// Closing the desktop window only hides it to the tray.
// Deletes waiting out their Undo window are sent only once the page is
// really going (pagehide, the desktop window closing to the tray or
// quitting): a hidden page, or one whose "leave site?" is answered with
// stay, can still undo them. A page hidden after their window ran out sends
// them then, as a mobile browser may close it without a pagehide.
// Resolves to a function that removes the listeners.
export async function saveOnClose(store: Store, closeAnyway: () => Promise<boolean> = async () => false): Promise<() => void> {
  const save = () => { void store.saveNow(); };
  const gone = () => { void store.saveNow(true); };
  const hidden = () => {
    if (!document.hidden) return;
    store.commitEndedHolds();
    save();
  };
  const leaving = (e: BeforeUnloadEvent) => {
    save();
    if (store.losesOnClose) e.preventDefault();
  };
  // The desktop window waits on its close request instead; a reload there
  // saves without asking.
  const prompt = !inTauri();
  window.addEventListener("beforeunload", prompt ? leaving : save);
  window.addEventListener("pagehide", gone);
  document.addEventListener("visibilitychange", hidden);
  let unlisten = () => {};
  let unlistenQuit = () => {};
  if (inTauri()) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const { listen } = await import("@tauri-apps/api/event");
    const { invoke } = await import("@tauri-apps/api/core");
    const win = getCurrentWindow();
    const saved = async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([store.saveNow(true), new Promise((r) => { timer = setTimeout(r, CLOSE_WAIT_MS); })]);
      clearTimeout(timer);
    };
    // Closing hides the window to the tray (src-tauri/src/lib.rs) and the
    // app keeps running, so the window must not be destroyed here.
    unlisten = await win.onCloseRequested(async (event) => {
      event.preventDefault();
      await saved();
    });
    let asking = false;
    // The tray's Quit: destroying the last window ends the app, so with
    // changes still unsaved it asks first and stays open unless told to quit.
    unlistenQuit = await listen("quit-requested", async () => {
      // Another Quit while the question is open waits for that answer; the
      // hold says so to the tray, which otherwise takes the webview for dead.
      if (asking) return void invoke("quit_hold", { hold: true }).catch(() => {});
      await saved();
      if (store.losesOnClose) {
        asking = true;
        // The tray ends the app on its own if the webview never answers; this
        // stops it while the person decides.
        await invoke("quit_hold", { hold: true }).catch(() => {});
        let quitting = false;
        try {
          await win.show().catch(() => {});
          await win.setFocus().catch(() => {});
          quitting = await closeAnyway();
        } finally {
          asking = false;
          if (!quitting) await invoke("quit_hold", { hold: false }).catch(() => {});
        }
        if (!quitting) return;
      }
      await win.destroy();
    });
  }
  return () => {
    window.removeEventListener("beforeunload", prompt ? leaving : save);
    window.removeEventListener("pagehide", gone);
    document.removeEventListener("visibilitychange", hidden);
    unlisten();
    unlistenQuit();
  };
}
