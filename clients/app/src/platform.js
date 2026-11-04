// Opens a link in the system browser. Inside Tauri the opener plugin does
// it; in a plain browser (tests, vite dev) a new tab does.
export async function openExternal(url) {
  if (window.__TAURI_INTERNALS__) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener");
  }
}
