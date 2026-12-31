import type { Store } from "../../store";
import { hostFor } from "../../extensions/hosts";
import { defaultsFor } from "./defaults";
import { OWN_FIELDS } from "./fields";
import { layoutOf } from "./layout";
import { savedView, savedViews, viewTag } from "./saved";
import { followed, humanize, recordFields, sourceChoices } from "./sources";
import { dated, groupable } from "./view_items";
import type { SavedView, ViewField, ViewSource } from "./types";

// What the assistant is told so that it can make or change a saved view: the
// sources with their fields, and the settings of the view asked about. The
// server checks what it proposes against the same list (saved_views.rs). No
// record is in it, and of a project, folder or tag no name but the view's tag.

// The fields of at most this many sources go to the model.
const TOLD = 6;
const OPTIONS = 30;

export const sourceKey = (s: ViewSource) => (s.kind === "records" ? `${s.extension}/${s.collection}` : s.kind);

export function sourceFields(store: Store, source: ViewSource): ViewField[] {
  if (source.kind !== "records") return OWN_FIELDS[source.kind];
  return recordFields(hostFor(store)?.collections().find((c) => c.extensionId === source.extension && c.collection === source.collection)?.schema);
}

// Each field with the settings it can be used for, by the rules that Display
// lists fields by.
function told(fields: ViewField[]) {
  const all = fields.some((f) => f.id === "title") ? fields : [{ id: "title", label: "Title", type: "text" } as ViewField, ...fields];
  const groups = groupable(all), dates = dated(all);
  return all.map((f) => {
    const shown = f.id !== "title" && f.type !== "image";
    return {
      id: f.id,
      type: f.type,
      ...(f.label !== humanize(f.id) && { label: f.label }),
      ...(f.options?.length && { options: f.options.slice(0, OPTIONS).map((o) => (o.label === humanize(o.value) || o.label === o.value ? { value: o.value } : o)) }),
      for: [
        f.id !== "title" && groups.includes(f) && "group",
        dates.includes(f) && ["date", "end"],
        f.type === "number" && "measure",
        f.type === "image" ? "picture" : "sort",
        shown && ["subtitle", "columns", "field"]
      ].flat().filter(Boolean)
    };
  });
}

function settings(store: Store, view: SavedView, open: boolean) {
  const { image: _image, created_at: _at, layout: _layout, tag: _tag, rev: _rev, source, ...rest } = view as SavedView & { rev?: number };
  const tag = viewTag(view);
  return {
    ...rest,
    source: sourceKey(source),
    ...(source.kind === "events" && tag && { filter: { tag } }),
    ...(["gallery", "custom"].includes(view.kind) && { layout: layoutOf(view, sourceFields(store, source), false) }),
    open
  };
}

const stem = (word: string) => word.replace(/s$/, "");
const wordsOf = (text: string) => new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2).map(stem));

// The view a message is about: the one it names in more than one word, the
// one that is open, one it names, or the last one of the conversation.
function viewOf(store: Store, prompt: string, open: string | undefined, last: string | null | undefined): SavedView | null {
  const said = ` ${prompt.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  const named = savedViews(store).filter((v) => said.includes(` ${v.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `));
  const shown = open ? savedView(store, open) : null;
  // Of two views with one name, the open one, else the newest.
  const best = named.find((v) => v.id === open) ?? named.at(-1);
  if (best && (!shown || /\S\s+\S/.test(best.name))) return best;
  return shown ?? (last ? savedView(store, last) : null);
}

export function viewsContext(store: Store, prompt: string, open: string | undefined, last: string | null | undefined) {
  const view = viewOf(store, prompt, open, last);
  const said = wordsOf(prompt);
  const choices = sourceChoices(store);
  const own = (s: ViewSource) => s.kind !== "records";
  const names = (c: { source: ViewSource; name: string }) => [...wordsOf(c.name)].some((w) => said.has(w));
  let picked = choices.filter((c) => (view && sourceKey(c.source) === sourceKey(view.source)) || names(c));
  if (!picked.length) picked = choices.filter((c) => own(c.source));
  const keys = new Set(picked.slice(0, TOLD).map((c) => sourceKey(c.source)));
  return {
    ...(view && { view: settings(store, followed(store, view), view.id === open) }),
    sources: choices.map(({ source }) => {
      const { image: _image, ...start } = defaultsFor(store, source);
      const key = sourceKey(source);
      return { key, fields: told(sourceFields(store, source)), start, ...(keys.has(key) && { told: true }) };
    })
  };
}
