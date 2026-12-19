// A stand-in for the desktop app's IPC with a made-up activity log, so drive.mjs
// can show the desktop-only activity log views in the web build:
//
//   AQUAMARINE_DRIVE_INIT=script/drive-desktop-stub.js node script/drive.mjs go focus wait 2000 nav today screenshot /tmp/x.png
//
// It is installed a second after load, so the app boots as the web app (no
// desktop onboarding); open the screen with `nav` after a `wait`.
(() => {
  if (window.top !== window) return;
  const now = Date.now();
  const min = 60000;
  const spans = [
    { start: now - 90 * min, end: now - 50 * min, app: "code", title: "focus.tsx - aquamarine" },
    { start: now - 50 * min, end: now - 35 * min, app: "org.mozilla.firefox", title: "Solid docs" },
    { start: now - 35 * min, end: now - 25 * min, app: "Slack", title: "#general" },
    // Runs past now, so a focus session started in the run has apps to show.
    { start: now - 25 * min, end: now + 30 * min, app: "code", title: "activity.rs - aquamarine" }
  ];
  let mode = "titles";
  const stub = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback: () => 0,
    invoke: async (cmd, args) => {
      if (cmd === "activity_status") return { mode, mine: true, supported: true, empty: false };
      if (cmd === "activity_set") { mode = args.mode; return null; }
      if (cmd === "activity_spans") return spans.filter((s) => s.end > args.from && s.start < args.to);
      if (cmd === "activity_clear") return null;
      throw new Error(`${cmd} is not in the stand-in`);
    }
  };
  addEventListener("load", () => setTimeout(() => { window.__TAURI_INTERNALS__ = stub; }, 1000));
})();
