import { createSignal, For, onMount, Show } from "solid-js";
import { createStore } from "solid-js/store";
import "../../styles/launcher.css";
import { Button } from "~/ui/button";
import { inTauri } from "../../platform";
import { attempt, notice } from "../../notify";
import { Row } from "./row";

// The launcher's window title, which the window rules below match
// (src-tauri/src/launcher.rs).
const TITLE = "^(Aquamarine launcher)$";
const HYPRLAND_LINES = [
  "bind = SUPER SHIFT, SPACE, exec, aquamarine --launcher",
  "bind = SUPER SHIFT, N, exec, aquamarine --capture",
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

type Entry = "launcher" | "capture";
const ENTRIES: [Entry, string][] = [["launcher", "Quick search key"], ["capture", "Quick capture key"]];

// The desktop app's keys for the launcher: on Search, and on Write. Where
// the desktop gives no app a key of its own (Wayland), the lines to bind
// both in Hyprland instead.
export function LauncherKeys() {
  const [keys, setKeys] = createStore<Partial<Record<Entry, LauncherKey>>>({});
  // The last key the app could not take; that entry keeps the one before it.
  // Any key set since may have made way for it, so that clears it.
  const [refused, setRefused] = createSignal<{ entry: Entry; why: string } | null>(null);
  const ask = async (entry: Entry, next: string | null) => setKeys(entry, await invoke<LauncherKey>("launcher_key", { entry, keys: next }));
  onMount(() => {
    if (inTauri()) for (const [entry] of ENTRIES) void ask(entry, null).catch(() => {});
  });
  async function set(entry: Entry, next: string) {
    try {
      await ask(entry, next);
      setRefused(null);
    } catch (e) {
      setRefused({ entry, why: e instanceof Error ? e.message : String(e) });
    }
  }
  const copy = () => attempt(async () => { await navigator.clipboard.writeText(HYPRLAND_LINES); notice({ text: "Copied" }); });
  return (
    <Show when={keys.launcher?.mode === "command"} fallback={
      <For each={ENTRIES}>{([entry, label]) => (
        <Show when={keys[entry]}>{(k) => (
          <EntryKey id={`${entry}-key`} label={label} keys={k().keys} onSet={(next) => void set(entry, next)}
            problem={(refused()?.entry === entry ? refused()!.why : k().error) ?? null} />
        )}</Show>
      )}</For>
    }>
      <Row label="Quick search and capture keys" hint="Bind keys to “aquamarine --launcher” and “aquamarine --capture”. Hyprland:" block>
        <pre class="launcher-lines">{HYPRLAND_LINES}</pre>
        <div><Button size="sm" variant="outline" onClick={copy}>Copy</Button></div>
      </Row>
    </Show>
  );
}

function EntryKey(props: { id: string; label: string; keys: string | null; problem: string | null; onSet: (keys: string) => void }) {
  function capture(e: KeyboardEvent) {
    if (e.key === "Tab" || (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.metaKey)) return;
    e.preventDefault();
    const keys = accelerator(e);
    if (keys) props.onSet(keys);
  }
  return (
    <Row label={props.label} for={props.id}>
      <div class="launcher-key">
        <div class="row">
          <input id={props.id} type="text" readonly value={props.keys ?? "Off"} aria-describedby={props.problem ? `${props.id}-error` : undefined}
            title="Press the new keys" onKeyDown={capture} />
          <Show when={props.keys}><Button size="sm" variant="ghost" aria-label={`Turn off ${props.label}`} onClick={() => props.onSet("")}>Turn off</Button></Show>
        </div>
        <Show when={props.problem}><p class="error" id={`${props.id}-error`} role="alert">{props.problem}</p></Show>
      </div>
    </Row>
  );
}
