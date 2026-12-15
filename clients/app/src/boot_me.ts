import type { Me } from "./types";

let taken = false;

// The GET /me answer the server's app page carries (web_app.rs `boot_me`),
// given once to the first refresh of the workspace it was made for. The
// desktop app's page has none.
export function takeBootMe(accountId: string | null): Me | null {
  if (taken || typeof document === "undefined") return null;
  taken = true;
  const tag = document.getElementById("boot-me");
  if (!tag) return null;
  tag.remove();
  try {
    const me = JSON.parse(tag.textContent ?? "") as Me;
    return me?.account?.id === accountId ? me : null;
  } catch {
    return null;
  }
}
