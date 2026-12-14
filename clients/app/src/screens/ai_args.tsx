import { createMemo, For, Show } from "solid-js";
import type { Store } from "../store";
import type { AiAction } from "../types";
import { diffText } from "../text_diff";

// The text a note tool writes, under the argument that holds it.
const NOTE_TEXT: Record<string, string> = { notes_create: "body", notes_update: "body", notes_append: "text", notes_replace_section: "text" };

// The note as it would read after the change, next to how it reads now.
// Only a waiting change is compared with the note: once applied, the note
// already holds it. A change sent to another server shows its arguments.
function noteChange(action: AiAction, store: Store | undefined): { before: string; after: string } | null {
  const key = NOTE_TEXT[action.tool];
  const args = action.arguments;
  const text = key ? args[key] : undefined;
  if (action.remote || typeof text !== "string") return null;
  const id = typeof args.id === "string" ? args.id : null;
  const page = action.status === "proposed" && id ? store?.pages.get(id) : undefined;
  const now = page?.body ?? "";
  if (action.tool === "notes_update") return { before: now, after: text };
  if (action.tool === "notes_append") return { before: now, after: now ? `${now.replace(/\n*$/, "")}\n${text}` : text };
  return { before: "", after: text };
}

// Unchanged text keeps two lines on each side of a change.
function around(text: string, first: boolean, last: boolean): string {
  const lines = text.split("\n");
  if (lines.length <= 5) return text;
  const head = first ? [] : lines.slice(0, 2);
  const tail = last ? [] : lines.slice(-3);
  return [...head, "…", ...tail].join("\n");
}

// What an action sends when accepted: a note's change as a diff, and its
// other arguments as name and value.
export function ActionArgs(props: { action: AiAction; store?: Store | undefined; class?: string }) {
  const change = () => noteChange(props.action, props.store);
  const parts = createMemo(() => {
    const c = change();
    return c ? diffText(c.before, c.after) : [];
  });
  const rest = () => Object.entries(props.action.arguments).filter(([k]) => !change() || k !== NOTE_TEXT[props.action.tool]);
  return (
    <>
      <Show when={parts().length}>
        <div class="ai-diff">
          <For each={parts()}>{(p, i) =>
            p.op === "eq" ? around(p.text, i() === 0, i() === parts().length - 1) : p.op === "del" ? <del>{p.text}</del> : <ins>{p.text}</ins>}</For>
        </div>
      </Show>
      <Show when={rest().length}>
        <dl class={props.class}>
          <For each={rest()}>{([key, value]) => (
            <><dt>{key}</dt><dd>{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</dd></>
          )}</For>
        </dl>
      </Show>
    </>
  );
}
