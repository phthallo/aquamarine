import { notice } from "./notify";

// What the server's page tells the web build (routes/web_app.rs): the
// address may name a screen as /<workspace>/app/<route>, which is where an
// OAuth or MCP sign-in returns, and the boot script leaves the flash
// messages of the request that redirected here in window.aquamarineFlash.

declare global {
  interface Window { aquamarineFlash?: unknown }
}

export interface Flash { kind: "" | "error"; message: string }

// The hash route a server path names, or null when it names none.
export function routeFromPath(pathname: string): { base: string; route: string } | null {
  const m = /^(\/[^/]+\/app)\/(.+?)\/*$/.exec(pathname);
  return m ? { base: m[1], route: m[2] } : null;
}

// The server's flash entries as toasts: "notice" is information and
// "alert" an error. Entries of any other shape are dropped.
export function flashToasts(raw: unknown): Flash[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): Flash[] => {
    const { kind, message } = (entry ?? {}) as { kind?: unknown; message?: unknown };
    if (typeof message !== "string" || !message) return [];
    if (kind === "notice") return [{ kind: "", message }];
    if (kind === "alert") return [{ kind: "error", message }];
    return [];
  });
}

// The workspace a /<workspace>/app address opens, which the page's boot
// script was written for.
export function pathAccount(pathname = location.pathname) {
  return /^\/([^/]+)\/app(?:\/|$)/.exec(pathname)?.[1] ?? null;
}

// Keeps the address naming the workspace the tab has open, so a reload
// opens that one.
export function followAccountPath(account: string | null) {
  const named = pathAccount();
  if (!account || !named || named === account) return;
  history.replaceState(history.state, "", `/${account}${location.pathname.slice(named.length + 1)}${location.search}${location.hash}`);
}

// Moves a /<workspace>/app/<route> address to /<workspace>/app#/<route>
// unless a hash route is already set. Run before the app first renders.
export function adoptPathRoute() {
  const found = routeFromPath(location.pathname);
  if (!found) return;
  const hash = location.hash.replace(/^#\/?/, "") ? location.hash : `#/${found.route}`;
  history.replaceState(history.state, "", `${found.base}${location.search}${hash}`);
}

// The path of the notification whose click opened this window (sw/notify.ts),
// taken out of the address so a reload doesn't open it again.
export function takeNotificationPath(): string | null {
  const query = new URLSearchParams(location.search);
  const path = query.get("notification");
  if (path === null) return null;
  query.delete("notification");
  const rest = query.toString();
  history.replaceState(history.state, "", `${location.pathname}${rest && `?${rest}`}${location.hash}`);
  return path;
}

// iOS draws the page under the notch and home indicator only with
// viewport-fit=cover, and its safe-area insets then pad the bars. Android
// browsers report the system bars as insets with cover even when the page
// stops above them, which left a blank band under the bottom bar, so only
// WebKit on iOS (the one engine with -webkit-touch-callout) gets it.
export function fitViewport() {
  if (!CSS.supports?.("-webkit-touch-callout", "none")) return;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (meta && !meta.content.includes("viewport-fit")) meta.content += ", viewport-fit=cover";
}

// Shows the page's flash messages one after another, each for as long as
// a toast of its kind stays up, and only once.
export function showFlash() {
  const queue = flashToasts(window.aquamarineFlash);
  delete window.aquamarineFlash;
  const next = () => {
    const flash = queue.shift();
    if (!flash) return;
    notice({ kind: flash.kind === "error" ? "failed" : "done", text: flash.message });
    setTimeout(next, flash.kind === "error" ? 6000 : 2500);
  };
  next();
}
