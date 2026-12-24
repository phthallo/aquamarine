// The shortcuts by group, and the "?" window that shows their keys.
import { createMemo, For, Show } from "solid-js";
import "../styles/keyboard_shortcuts.css";
import { SHORTCUTS, keyLabel, keysOf } from "../shortcuts";
import { extensionShortcuts } from "../actions/extension";
import { useStore } from "../solid";
import type { Store } from "../store";

const GROUPS = ["App", "Go to", "Lists", "Notes"] as const;

// Compared by content: a new object would rebuild the row being edited each
// time the store changes.
export function useShortcutGroups(from: Store) {
  const store = useStore(from);
  return createMemo(() => [
    ...GROUPS.map((name) => ({ name, rows: SHORTCUTS.filter((s) => s.group === name && (store().aiEnabled || s.id !== "ask")).map(({ id, label }) => ({ id, label })) })),
    { name: "Extensions", rows: extensionShortcuts(store()) }
  ].filter((g) => g.rows.length), undefined, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
}

export function ShortcutList(props: { store: Store; onClose: () => void }) {
  const all = useShortcutGroups(props.store);
  const groups = () => all().map((g) => ({ ...g, rows: g.rows.filter((r) => keysOf(r.id)) })).filter((g) => g.rows.length);
  return (
    <div class="shortcut-list">
      <For each={groups()}>{(group) => (
        <section>
          <h3>{group.name}</h3>
          <ul>
            <For each={group.rows}>{(r) => (
              <li><span>{r.label}</span><Show when={keysOf(r.id)}>{(keys) => <kbd>{keyLabel(keys())}</kbd>}</Show></li>
            )}</For>
          </ul>
        </section>
      )}</For>
      <a href="#/settings/general/keyboard-shortcuts" onClick={() => props.onClose()}>Change shortcuts</a>
    </div>
  );
}
