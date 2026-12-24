// Settings › General › Keyboard shortcuts.
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { RotateCcw } from "lucide-solid";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { SEARCH, assigned, chordOf, chosenShortcuts, clashes, defaultKeys, keyLabel, keysOf, refusal, type ShortcutKeys } from "../../shortcuts";
import { attempt, undoNote } from "../../notify";
import type { Store } from "../../store";
import { useShortcutGroups } from "../shortcut_list";
import { Row } from "./row";

const save = (store: Store, shortcuts: ShortcutKeys) => attempt(() => store.updatePreferences({ shortcuts }));

// The shortcut being given new keys. `problem` is why `keys` were not taken;
// with `replace`, they can be taken from the shortcut that has them.
interface Asking { id: string; keys?: string; problem?: string; replace?: boolean }

export function KeyboardShortcuts(props: { store: Store }) {
  const [asking, setAsking] = createSignal<Asking | null>(null);
  const groups = useShortcutGroups(props.store);
  // One without a row, such as a removed extension's or Ask AI with AI off,
  // has no label; it gives way without asking.
  const labelOf = (id: string) => groups().flatMap((g) => g.rows).find((r) => r.id === id)?.label;

  function take(id: string, keys: string) {
    const refused = refusal(id, keys);
    if (refused) return setAsking({ id, keys, problem: refused });
    const holders = clashes(id, keys).filter(labelOf);
    if (holders.length) {
      const names = holders.map(labelOf).join(" and ");
      return setAsking({ id, keys, problem: `${keyLabel(keys)} is used by ${names}.`, replace: !holders.includes(SEARCH) });
    }
    set(id, keys);
  }
  function set(id: string, keys: string) {
    setAsking(null);
    void save(props.store, assigned(id, keys));
  }

  return (
    <div class="shortcut-list">
      <For each={groups()}>{(group) => (
        <div class="group">
          <h2>{group.name}</h2>
          <For each={group.rows}>{(r) => (
            <ShortcutRow id={r.id} label={r.label} asking={asking()?.id === r.id ? asking() : null}
              onAsk={() => setAsking({ id: r.id })} onCancel={() => setAsking((a) => (a?.id === r.id ? null : a))}
              onKeys={(keys) => take(r.id, keys)} onSet={(keys) => set(r.id, keys)} />
          )}</For>
        </div>
      )}</For>
    </div>
  );
}

function ShortcutRow(props: {
  id: string; label: string; asking: Asking | null;
  onAsk: () => void; onCancel: () => void; onKeys: (keys: string) => void; onSet: (keys: string) => void;
}) {
  let row!: HTMLDivElement;
  const problemId = `shortcut-${props.id}-problem`;
  const changed = () => (keysOf(props.id) ?? "") !== defaultKeys(props.id);
  // The control that had focus is replaced, so focus goes to the one in its place.
  const settle = (act: () => void) => {
    act();
    queueMicrotask(() => row.querySelector<HTMLElement>("input, .shortcut-key")?.focus());
  };
  function press(e: KeyboardEvent) {
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    if (e.key === "Tab" && plain) return;
    // The app's own shortcuts must not run for keys pressed here.
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    if (e.key === "Escape" && plain && !e.shiftKey) return settle(props.onCancel);
    const keys = chordOf(e);
    if (keys) settle(() => props.onKeys(keys));
  }
  const away = (to: EventTarget | null) => { if (props.asking && to && !row.contains(to as Node)) props.onCancel(); };
  // No relatedTarget: the window lost focus, or Chromium removed the control
  // that had it, as each step here does.
  const left = (e: FocusEvent) => away(e.relatedTarget);
  createEffect(() => {
    if (!props.asking) return;
    const pressed = (e: PointerEvent) => away(e.target);
    document.addEventListener("pointerdown", pressed, true);
    onCleanup(() => document.removeEventListener("pointerdown", pressed, true));
  });
  const cancel = () => <Button size="sm" variant="ghost" onClick={() => settle(props.onCancel)}>Cancel</Button>;
  return (
    <Row label={props.label} ref={(el) => { row = el; el.addEventListener("focusout", left); }}>
      <Show when={props.asking} fallback={
        <div class="shortcut-control">
          <Show when={changed()}>
            <IconButton size="sm" label={`Reset ${props.label}`} onClick={() => settle(() => (defaultKeys(props.id) ? props.onKeys(defaultKeys(props.id)) : props.onSet("")))}>
              <RotateCcw size={16} aria-hidden="true" />
            </IconButton>
          </Show>
          <Button size="sm" variant="ghost" class="shortcut-key" title="Change" onClick={() => settle(props.onAsk)}>
            <span class="sr-only">{props.label}: </span>
            <Show when={keysOf(props.id)} fallback="Off">{(keys) => <kbd>{keyLabel(keys())}</kbd>}</Show>
          </Button>
        </div>
      }>{(asking) => (
        <>
          <div class="shortcut-control">
            <input type="text" readonly aria-label={`New keys for ${props.label}`} placeholder="Press keys" value={asking().keys ? keyLabel(asking().keys!) : ""}
              aria-describedby={asking().problem ? problemId : undefined} on:keydown={press} />
            <Show when={props.id !== SEARCH && keysOf(props.id)}>
              <Button size="sm" variant="ghost" onClick={() => settle(() => props.onSet(""))}>Turn off</Button>
            </Show>
            <Show when={!asking().problem}>{cancel()}</Show>
          </div>
          <Show when={asking().problem}>
            <div class="shortcut-problem">
              <p class="error" id={problemId} role="alert">{asking().problem}</p>
              <Show when={asking().replace}>
                <Button size="sm" variant="outline" onClick={() => settle(() => props.onSet(asking().keys!))}>Replace</Button>
              </Show>
              {cancel()}
            </div>
          </Show>
        </>
      )}</Show>
    </Row>
  );
}

export function ResetShortcuts(props: { store: Store }) {
  const count = () => Object.keys(chosenShortcuts()).length;
  function reset() {
    const before = chosenShortcuts();
    const n = count();
    // The button is about to be disabled, which would drop its focus.
    document.querySelector<HTMLElement>(".shortcut-list .shortcut-key")?.focus();
    void save(props.store, {}).then((ok) => {
      if (ok) undoNote(`Reset ${n} ${n === 1 ? "shortcut" : "shortcuts"}`, () => props.store.updatePreferences({ shortcuts: before }), () => props.store.updatePreferences({ shortcuts: {} }));
    });
  }
  return <Button size="sm" variant="outline" class="settings-title-action" disabled={!count()} onClick={reset}>Reset all</Button>;
}
