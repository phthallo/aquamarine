import { createSignal, onMount, Show } from "solid-js";
import "../../styles/launcher.css";
import { Button } from "~/ui/button";
import { inTauri } from "../../platform";
import { attempt, note } from "../../notify";
import { Row } from "./row";

// The launcher's window title, which the window rules below match
// (src-tauri/src/launcher.rs).
const TITLE = "^(Aquamarine launcher)$";
export const HYPRLAND_LINES = [
  "bind = SUPER SHIFT, SPACE, exec, aquamarine --launcher",
  ...["float", "center", "pin", "stay_focused"].map((rule) => `windowrule = ${rule} on, match:title ${TITLE}`)
].join("\n");

// `error`: why `keys` was not taken when the app started.
type LauncherKey = { mode: "global" | "command"; keys: string | null; error?: string | null };

const MODIFIER_CODES = /^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/;

// The key the app registers for a key press in the key field, written the
// way the desktop app's shortcut parser reads it ("Alt+Space",
// "Ctrl+Shift+K"). Null for a bare key or a modifier alone.
export function accelerator(e: Pick<KeyboardEvent, "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "code">): string | null {
  if (!e.code || MODIFIER_CODES.test(e.code)) return null;
  const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Super"].filter(Boolean);
  if (!mods.length) return null;
  const key = e.code.replace(/^Key(?=[A-Z]$)/, "").replace(/^Digit(?=\d$)/, "");
  return [...mods, key].join("+");
}

const invoke = <T,>(cmd: string, args?: Record<string, unknown>) => import("@tauri-apps/api/core").then((m) => m.invoke<T>(cmd, args));

// The desktop app's key for the launcher. Where the desktop gives no app a
// key of its own (Wayland), the lines to bind one in Hyprland instead.
export function LauncherKey() {
  const [key, setKey] = createSignal<LauncherKey | null>(null);
  // A key the app could not take; the one before it stays.
  const [refused, setRefused] = createSignal<string | null>(null);
  onMount(() => {
    if (inTauri()) invoke<LauncherKey>("launcher_key", { keys: null }).then(setKey, () => {});
  });
  async function set(keys: string) {
    try {
      setKey(await invoke<LauncherKey>("launcher_key", { keys }));
      setRefused(null);
    } catch (e) {
      setRefused(e instanceof Error ? e.message : String(e));
    }
  }
  const problem = () => refused() ?? key()?.error ?? null;
  const copy = () => attempt(async () => { await navigator.clipboard.writeText(HYPRLAND_LINES); note("Copied"); });
  function capture(e: KeyboardEvent) {
    if (e.key === "Tab" || (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.metaKey)) return;
    e.preventDefault();
    const keys = accelerator(e);
    if (keys) void set(keys);
  }
  return (
    <Show when={key()}>{(k) => (
      <Show when={k().mode === "global"} fallback={
        <Row label="Quick search key" hint="Bind a key to “aquamarine --launcher” in your desktop's keyboard settings. In Hyprland, add these lines:" block>
          <pre class="launcher-lines">{HYPRLAND_LINES}</pre>
          <div><Button size="sm" variant="outline" onClick={copy}>Copy</Button></div>
        </Row>
      }>
        <Row label="Quick search key" hint="Opens search and the write box over any app." for="launcher-key">
          <div class="row">
            <input id="launcher-key" class="launcher-key" readonly value={k().keys ?? "Off"} aria-describedby="launcher-key-label"
              title="Press the new keys" onKeyDown={capture} />
            <Show when={k().keys}><Button size="sm" variant="ghost" onClick={() => void set("")}>Turn off</Button></Show>
          </div>
          <Show when={problem()}><p class="error" role="alert">{problem()}</p></Show>
        </Row>
      </Show>
    )}</Show>
  );
}
