import { retagViews } from "../../views/generic/saved";
import { createMemo, createSignal, Show } from "solid-js";
import type { Store } from "../../store";
import type { TagUse } from "../../types";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { confirm } from "../confirm";
import { ColorSwatches } from "~/ui/color-swatches";
import { removeItem, SettingsList, useLoad } from "./row";
import "../../styles/later/tag_menu.css";

export const TAG_COLORS = ["gray", "blue", "teal", "green", "amber", "rose", "violet"];
const SEARCH_FROM = 10;

const deleteTagAsk = (tag: TagUse) => ({ title: `Delete #${tag.name} from ${tag.uses} ${tag.uses === 1 ? "item" : "items"}?`, action: "Delete" });

export function confirmTagDelete(tag: TagUse) {
  const ask = deleteTagAsk(tag);
  return confirm(ask.title, { action: ask.action, danger: true });
}

export function Tags(props: { store: Store }) {
  const { value: tags, setValue: setTags, error, load } = useLoad(() => props.store.api.tagUses());
  const replace = (next: TagUse) => setTags((list) => (list || []).map((t) => (t.id === next.id ? next : t)));
  // The chips elsewhere read colours from the store, so every edit here is
  // mirrored into it.
  async function rename(tag: TagUse, input: HTMLInputElement) {
    const name = input.value;
    if (name.trim() === tag.name || !name.trim()) return;
    const ok = await attempt(async () => {
      const next = await props.store.renameTag(tag, name.trim());
      replace(next);
      props.store.setTagColor(tag.name, null);
      props.store.setTagColor(next.name, next.color);
      await retagViews(props.store, tag.name, next.name);
      // The server rewrote `#old` in notes and tasks; a stale copy saved
      // from here would bring the old tag back.
      void props.store.sync();
    });
    // The list keeps the old name, so the field shows it again.
    if (!ok) input.value = tag.name;
  }
  async function recolor(tag: TagUse, color: string) {
    await attempt(async () => {
      const next = await props.store.api.updateTag(tag.id, { color });
      replace(next);
      props.store.setTagColor(next.name, next.color);
    });
  }
  async function remove(tag: TagUse) {
    await removeItem(tag, setTags, deleteTagAsk(tag), () => props.store.api.deleteTag(tag.id), () => {
      props.store.setTagColor(tag.name, null);
      void props.store.sync();
    });
  }
  // Most used first; past SEARCH_FROM tags a search box narrows them.
  const [query, setQuery] = createSignal("");
  const shown = createMemo(() => {
    const list = tags();
    if (!list) return list;
    const words = query().trim().replace(/^#/, "").toLowerCase();
    return [...list].filter((t) => !words || t.name.toLowerCase().includes(words)).sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name));
  });
  // One tag at a time opens to rename, recolour or delete.
  const [open, setOpen] = createSignal<string | null>(null);
  return (
    <>
      <Show when={(tags()?.length ?? 0) > SEARCH_FROM}>
        <input type="search" enterkeyhint="search" class="tag-search" placeholder="Search tags" aria-label="Search tags" value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
      </Show>
      <SettingsList items={shown()} error={error()} retry={load} empty={query() ? "No tag matches" : "No tags yet. Type #name in a task or note to add one."} label="Tags">{(tag) => (
        <div class="row tag-row" data-tag-menu={tag.name}>
          <button type="button" class="tag-open" aria-expanded={open() === tag.id} onClick={() => setOpen(open() === tag.id ? null : tag.id)}>
            <span class={`tag-dot c-${tag.color || "gray"}`} aria-hidden="true" />
            <span class="tag-name">#{tag.name}</span>
            <span class="hint">{tag.uses} {tag.uses === 1 ? "use" : "uses"}</span>
          </button>
          <Show when={open() === tag.id}>
            <div class="tag-edit">
              <input type="text" maxlength={40} value={tag.name} aria-label={`Rename #${tag.name}`} onChange={(e) => rename(tag, e.currentTarget)} />
              <ColorSwatches colors={TAG_COLORS} value={tag.color} label={`Colour of #${tag.name}`} onChange={(c) => recolor(tag, c)} />
              <Button size="sm" variant="outline" onClick={() => remove(tag)}>Delete</Button>
            </div>
          </Show>
        </div>
      )}</SettingsList>
    </>
  );
}
