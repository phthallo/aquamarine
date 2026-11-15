import { createSignal, For, onMount, Show } from "solid-js";
import type { Store } from "../../store";
import type { TagUse } from "../../types";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { confirm } from "../confirm";
import { ColorSwatches } from "../shared_fields";

export const TAG_COLORS = ["gray", "blue", "teal", "green", "amber", "rose", "violet"];

export function confirmTagDelete(tag: TagUse) {
  return confirm(`Delete #${tag.name} from ${tag.uses} ${tag.uses === 1 ? "item" : "items"}?`, { action: "Delete", danger: true });
}

export function Tags(props: { store: Store }) {
  const [tags, setTags] = createSignal<TagUse[] | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  onMount(async () => {
    try {
      setTags(await props.store.api.tagUses());
    } catch (e) {
      setError((e as Error).message);
    }
  });
  const replace = (next: TagUse) => setTags((list) => (list || []).map((t) => (t.id === next.id ? next : t)));
  // The chips elsewhere read colours from the store, so every edit here is
  // mirrored into it.
  async function rename(tag: TagUse, name: string) {
    if (name.trim() === tag.name || !name.trim()) return;
    await attempt(async () => {
      const next = await props.store.api.updateTag(tag.id, { name: name.trim() });
      replace(next);
      props.store.setTagColor(tag.name, null);
      props.store.setTagColor(next.name, next.color);
    });
  }
  async function recolor(tag: TagUse, color: string) {
    await attempt(async () => {
      const next = await props.store.api.updateTag(tag.id, { color });
      replace(next);
      props.store.setTagColor(next.name, next.color);
    });
  }
  async function remove(tag: TagUse) {
    if (!(await confirmTagDelete(tag))) return;
    if (await attempt(() => props.store.api.deleteTag(tag.id))) {
      setTags((list) => (list || []).filter((t) => t.id !== tag.id));
      props.store.setTagColor(tag.name, null);
    }
  }
  return (
    <Show when={!error()} fallback={<div class="empty error">{error()}</div>}>
      <For each={tags() || []} fallback={<Show when={tags()}><div class="empty">Add #tags to tasks and pages and they appear here.</div></Show>}>{(tag) => (
        <div class="row">
          <div>
            <input type="text" maxlength={40} value={tag.name} aria-label="Name" onChange={(e) => rename(tag, e.currentTarget.value)} />
            <div class="hint">{tag.uses} {tag.uses === 1 ? "use" : "uses"}</div>
          </div>
          <div class="row">
            <ColorSwatches colors={TAG_COLORS} value={tag.color} label={`Colour of #${tag.name}`} onChange={(c) => recolor(tag, c)} />
            <Button size="sm" variant="destructive" onClick={() => remove(tag)}>Delete</Button>
          </div>
        </div>
      )}</For>
    </Show>
  );
}
