import { onCleanup } from "solid-js";
import { inTauri } from "../platform";
import type { Nav } from "./shell";

// What the launcher window (launcher.tsx) asks the main window to open.
export type LauncherTarget =
  | { go: string }
  | { page: string }
  | { task: string }
  | { routine: string }
  | { open: string; extra?: Record<string, unknown> | undefined }
  | { daily: true };

export type LauncherNav = Pick<Nav, "go" | "page" | "task" | "routine" | "open" | "daily">;

// The payload comes from another webview, so only the known shapes with
// text ids are run.
export function runLauncherTarget(nav: LauncherNav, target: unknown) {
  if (!target || typeof target !== "object") return;
  const t = target as Record<string, unknown>;
  const text = (v: unknown): v is string => typeof v === "string" && v.length > 0;
  if (text(t.go)) nav.go(t.go);
  else if (text(t.page)) nav.page(t.page);
  else if (text(t.task)) nav.task(t.task);
  else if (text(t.routine)) nav.routine(t.routine);
  else if (text(t.open)) nav.open(t.open, t.extra && typeof t.extra === "object" ? t.extra as Record<string, unknown> : undefined);
  else if (t.daily === true) nav.daily();
}

// In the main window's shell, while it is mounted: opens what the launcher picked.
export function followLauncher(nav: LauncherNav) {
  if (!inTauri()) return;
  let stop: (() => void) | null = null;
  let stopped = false;
  void import("@tauri-apps/api/event").then(({ listen }) => listen("launcher-open", (e) => runLauncherTarget(nav, e.payload))).then((un) => {
    if (stopped) un();
    else stop = un;
  }, () => {});
  onCleanup(() => { stopped = true; stop?.(); });
}
