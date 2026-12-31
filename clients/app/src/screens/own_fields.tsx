// The fields of a collection made without an extension (extensions/own.ts):
// each change is saved as it is made, with Undo. What each may do is the
// server's to say (own_collections.rs), and it says so in words.
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { Superseded } from "../api";
import { hostFor } from "../extensions/hosts";
import { movedFields, ownKind, type OwnCollection, type OwnKind } from "../extensions/own";
import type { FieldOps } from "../extensions/own_sealed";
import { keptEdits } from "../kept_edits";
import { nextTask } from "../next_task";
import { attempt, EditedSince, errorText, notice, NOTHING, Refused, undoNote } from "../notify";
import { useStore } from "../solid";
import type { Store } from "../store";
import { AddRow } from "~/ui/add-row";
import { Button } from "~/ui/button";
import { adrift, FieldRows, type FieldRow } from "~/ui/field-rows";
import { quoted } from "./own_words";

// What was typed and not saved yet, and what the last change of a type didn't
// take along, by the id that the field had before it.
interface Kept {
  names: Record<string, string>;
  add?: { name: string; type: OwnKind } | undefined;
  lost: Record<string, { values: number; of: number }>;
}

const TITLE = "title";
const TYPES: { value: OwnKind; label: string }[] = [
  { value: "text", label: "Text" }, { value: "person", label: "Person" }, { value: "date", label: "Date" },
  { value: "number", label: "Number" }, { value: "checkbox", label: "Checkbox" }
];
const typeLabel = (kind: OwnKind) => TYPES.find((t) => t.value === kind)!.label;
// MAX_FIELDS and KEPT on the server.
const MAX_FIELDS = 30;
const DAYS_KEPT = 30;
const DAY_MS = 86400000;
const OFFLINE = "Needs a connection";

// The changes of a collection run one after the other, each on the fields as
// the one before left them, also once the page is gone.
const queues = new Map<string, Promise<unknown>>();
const [turns, setTurns] = createSignal(0);

const oneLine = (text: string) => text.trim().replace(/\s+/g, " ");
const fieldName = (own: OwnCollection, id: string) => String((own.schema.properties[id] ?? own.removed[id]?.property)?.title ?? id);
const fieldNow = (own: OwnCollection, id: string) => (id in own.schema.properties ? id : movedFields(own)[id] ?? null);
const kindNow = (own: OwnCollection, id: string) => ownKind(own.schema.properties[id] ?? own.removed[id]?.property);

// How many days a removed field stays, or null where its values are gone.
function daysLeft(own: OwnCollection, id: string) {
  const { property, at } = own.removed[id] ?? {};
  if (!property) return null;
  const left = Math.ceil((Date.parse(at ?? "") + DAYS_KEPT * DAY_MS - Date.now()) / DAY_MS);
  return Number.isNaN(left) ? DAYS_KEPT : Math.min(DAYS_KEPT, Math.max(0, left));
}
const inDays = (days: number) => (days === 0 ? "today" : `in ${days} ${days === 1 ? "day" : "days"}`);

// The field of type `kind` that `field` was before, with everything between
// them still there: putting that back brings back what didn't fit since.
function earlier(own: OwnCollection, field: string, kind: OwnKind) {
  for (let at = field, n = 0; n < Object.keys(own.removed).length; n++) {
    const from = Object.keys(own.removed).filter((id) => own.removed[id]!.into === at && own.removed[id]!.property)
      .sort((a, b) => (own.removed[b]!.at ?? "").localeCompare(own.removed[a]!.at ?? ""))[0];
    if (!from) return null;
    if (kindNow(own, from) === kind) return from;
    at = from;
  }
  return null;
}

// What can be done to the fields of the collection `id`, by a page or by an
// Undo after it.
function fieldChanges(store: Store, id: string) {
  const host = () => hostFor(store)!;
  const { generation } = store;
  const kept = keptEdits<Kept>(store, "record");
  const key = `${id}/fields`;
  const edits = (): Kept => (turns(), kept.get(key) ?? { names: {}, lost: {} });
  const edit = (change: Partial<Kept>) => {
    if (store.stale(generation)) return;
    const next = { ...edits(), ...change };
    kept.set(key, Object.keys(next.names).length || next.add || Object.keys(next.lost).length ? next : null);
    setTurns((n) => n + 1);
  };

  const queued = <T,>(run: () => Promise<T>) => {
    const mine = (queues.get(id) ?? Promise.resolve()).then(() => {
      if (store.stale(generation)) throw new Superseded();
      return run();
    });
    const over = mine.catch(() => {}).then(() => { if (queues.get(id) === over) queues.delete(id); });
    queues.set(id, over);
    return mine;
  };
  // Asked between the requests of a change too: another person can have signed
  // in to the same workspace since.
  const own = () => {
    if (store.stale(generation)) throw new Superseded();
    const now = host().ownCollection(id);
    if (!now) throw new Refused(host().ownMissing());
    return now;
  };
  // The field that `field` is now. One that is gone says so.
  const live = (now: OwnCollection, field: string) => {
    const at = fieldNow(now, field);
    if (!at) throw new Refused(`${quoted(fieldName(now, field))} was removed from ${quoted(now.name)}.`);
    return at;
  };
  const save = async (ops: FieldOps & Record<string, unknown>) => {
    own();
    await host().changeOwn(id, ops);
  };
  const countLost = async (ops: FieldOps & Record<string, unknown>) => (await host().changeOwn(id, ops, true)).values;

  // What a page typed for a field, whatever type it got since.
  const typed = (now: OwnCollection, field: string) => Object.entries(edits().names).find(([at]) => fieldNow(now, at) === field)?.[1];
  const type = (now: OwnCollection, field: string, text: string | null) => {
    const names = Object.fromEntries(Object.entries(edits().names).filter(([at]) => fieldNow(now, at) !== field));
    edit({ names: text === null ? names : { ...names, [field]: text } });
  };

  const rename = (field: string, from: string, to: string, verb: "undo" | "redo") => () => queued(async () => {
    await host().readOwn();
    const at = live(own(), field);
    if (fieldName(own(), at) !== from) throw new EditedSince(verb);
    await save({ change: [{ field: at, name: to }] });
  });
  // Saves what is typed over a field's name.
  const saveName = (field: string, text: string) => queued(async () => {
    if (typed(own(), field) !== text) return;
    if (!oneLine(text)) throw new Error("A field's name can't be blank");
    // Another device may have named it since: Undo puts that name back.
    if (oneLine(text) !== fieldName(own(), live(own(), field))) await host().readOwn();
    const at = live(own(), field);
    const from = fieldName(own(), at);
    if (oneLine(text) !== from) {
      await save({ change: [{ field: at, name: text }] });
      const to = fieldName(own(), at);
      undoNote(`Renamed ${quoted(from)} to ${quoted(to)}`, rename(at, to, from, "undo"), rename(at, from, to, "redo"));
    }
    if (typed(own(), at) === text) type(own(), at, null);
  });

  // The nearest field on one side of `field` in `order` that is still there.
  const beside = (now: OwnCollection, order: string[], field: string, step: 1 | -1) => {
    for (let i = order.indexOf(field) + step; order[i]; i += step) {
      const at = fieldNow(now, order[i]!);
      if (at) return at;
    }
    return undefined;
  };
  // Puts `field` where `to` has it, unless it left its place in `was`.
  const place = (field: string, was: string[], to: string[], verb: "undo" | "redo") => () => queued(async () => {
    await host().readOwn();
    const now = own();
    const at = live(now, field);
    const i = now.order.indexOf(at);
    if (now.order[i - 1] !== beside(now, was, field, -1) && now.order[i + 1] !== beside(now, was, field, 1)) throw new EditedSince(verb);
    await save({ change: [{ field: at, after: beside(now, to, field, -1) ?? TITLE }] });
  });
  const move = (field: string, by: 1 | -1) => queued(async () => {
    const now = own();
    const at = live(now, field);
    const to = now.order.indexOf(at) + by;
    if (to < 1 || to >= now.order.length) return;
    await save({ change: [{ field: at, after: now.order[by < 0 ? to - 1 : to]! }] });
    const after = own();
    undoNote(`Moved ${quoted(fieldName(after, at))} to ${after.order.indexOf(at) + 1} of ${after.order.length}`, place(at, after.order, now.order, "undo"), place(at, now.order, after.order, "redo"));
  });

  // `made`: the name it was added with. Its Undo takes back no more than that.
  const hide = (field: string, made?: string) => () => queued(async () => {
    if (made) await host().readOwn();
    const now = own();
    const at = fieldNow(now, field);
    if (!at) return NOTHING;
    if (made && (at !== field || fieldName(now, at) !== made || await countLost({ remove: [at] }))) throw new EditedSince("undo");
    await save({ remove: [at] });
    focusField(id, at);
    return undefined;
  });
  const show = (field: string) => () => queued(async () => {
    if (field in own().schema.properties) return NOTHING;
    await save({ restore: [field] });
    focusField(id, field);
    return undefined;
  });
  const remove = (field: string) => queued(async () => {
    const at = live(own(), field);
    const name = fieldName(own(), at);
    await save({ remove: [at] });
    undoNote(`Removed ${quoted(name)}`, show(at), hide(at));
  });

  // A change of the type of `at`, which gives it a new id. Answers how many
  // values don't fit, as counted before. More than `most` were edited since.
  async function convert(at: string, ops: FieldOps & Record<string, unknown>, most = Infinity, verb: "undo" | "redo" = "undo") {
    const values = await countLost(ops);
    if (values > most) throw new EditedSince(verb);
    const of = values ? Math.max(values, await countLost({ remove: [at] })) : 0;
    await save(ops);
    const { [at]: _, ...lost } = edits().lost;
    edit({ lost: values ? { ...lost, [at]: { values, of } } : lost });
    focusField(id, live(own(), at));
    return { values, of };
  }
  // From `was`, whose values went into `to`, back to `was`, unless its type
  // changed again since. `most`: how many values don't fit without an edit.
  const back = (was: string, to: string, most: number, verb: "undo" | "redo") => () => queued(async () => {
    await host().readOwn();
    const now = own();
    if (was in now.schema.properties) return NOTHING;
    if (live(now, to) !== to) throw new EditedSince(verb);
    await convert(to, { restore: [was] }, most, verb);
    return undefined;
  });
  const retype = (field: string, kind: OwnKind) => queued(async () => {
    await host().readOwn();
    const now = own();
    const at = live(now, field);
    if (kindNow(now, at) === kind) return;
    const was = earlier(now, at, kind);
    const lost = await convert(at, was ? { restore: [was] } : { change: [{ field: at, type: kind }] });
    const to = live(own(), at);
    undoNote(`Changed ${quoted(fieldName(own(), to))} to ${typeLabel(kind).toLowerCase()}${lost.values ? `. ${lostText(lost)}` : ""}`,
      back(at, to, 0, "undo"), back(to, at, lost.values, "redo"));
  });

  const putBack = async (field: string) => {
    if (await show(field)() !== NOTHING) undoNote(`Put back ${quoted(fieldName(own(), field))}`, hide(field), show(field));
  };

  const add = (name: string, kind: OwnKind) => queued(async () => {
    // One that another device just added isn't taken for this one, which is last.
    await host().readOwn();
    const before = own().order;
    await save({ add: [{ name, type: kind }] });
    const at = own().order.filter((field) => !before.includes(field)).at(-1);
    // The server takes one with the name and type of another for that one.
    if (!at) throw new Error(`${own().name} already has ${oneLine(name)}`);
    // The box for a new one goes with the last that fits.
    focusField(id, at);
    const made = fieldName(own(), at);
    undoNote(`Added ${quoted(made)}`, hide(at, made), show(at));
  });

  return { edits, edit, typed, type, saveName, move, remove, retype, putBack, add };
}

const lostText = ({ values, of }: { values: number; of: number }) => `${values} of ${of} ${of === 1 ? "value" : "values"} ${values === 1 ? "doesn't" : "don't"} fit`;

// A field that came back or changed gets the focus when nothing else has it,
// as the button that did it is gone. One that an Undo removes gives it to
// "Put back", or to the closed list that has it.
function focusField(id: string, field: string) {
  nextTask(() => {
    if (!adrift()) return;
    const page = [...document.querySelectorAll<HTMLElement>("[data-own-fields]")].find((el) => el.dataset.ownFields === id);
    const row = page?.querySelector<HTMLElement>(`[data-id="${CSS.escape(field)}"]`);
    (row?.closest("details:not([open])")?.querySelector("summary") ?? row?.querySelector<HTMLElement>("select, button"))?.focus();
  });
}

export function OwnFields(props: { store: Store; own: OwnCollection; show: (path: string, keep?: boolean) => void }) {
  const store = useStore(props.store);
  const changes = fieldChanges(props.store, props.own.id);
  const [errors, setErrors] = createSignal<Record<string, string>>({});
  let page!: HTMLDivElement;
  let left = false;
  const off = () => (store().offline ? OFFLINE : undefined);

  // A field keeps its row, and so the focus and the caret, as its type changes
  // its id.
  const keys = new Map<string, string>();
  const rows = createMemo(() => {
    const { own } = props;
    const used = new Set<string>();
    return own.order.map((id) => {
      let key = keys.get(id) ?? keys.get(Object.keys(own.removed).find((from) => own.removed[from]!.into === id && keys.has(from)) ?? "") ?? id;
      if (used.has(key)) key = id;
      used.add(key);
      keys.set(id, key);
      return { key, id };
    });
  });
  const idOf = (key: string) => rows().find((row) => row.key === key)?.id;
  const lostOf = (key: string, id: string): FieldRow["lost"] => {
    const was = Object.keys(changes.edits().lost).find((from) => props.own.removed[from]?.into === id);
    const days = was ? daysLeft(props.own, was) : null;
    if (!was || days === null) return undefined;
    const lost = changes.edits().lost[was]!;
    return { text: `${lostText(lost)} and ${lost.values === 1 ? "goes" : "go"} ${inDays(days)}`, undo: () => void run(key, () => changes.retype(id, kindNow(props.own, was))) };
  };
  const shown = (): FieldRow[] => rows().map(({ key, id }) => ({
    key, id, name: fieldName(props.own, id), text: changes.typed(props.own, id) ?? fieldName(props.own, id), type: kindNow(props.own, id),
    fixed: id === TITLE, error: errors()[key], lost: lostOf(key, id)
  }));

  const setError = (key: string, text: string) => setErrors(({ [key]: _, ...rest }) => (text ? { ...rest, [key]: text } : rest));
  // Runs a change of one row, and says under it why it wasn't made.
  async function run(key: string, change: (id: string) => Promise<unknown>) {
    const id = idOf(key);
    if (!id) return false;
    setError(key, "");
    try {
      await change(id);
      return true;
    } catch (e) {
      if (e instanceof Superseded) return false;
      if (left || !idOf(key)) notice({ kind: "failed", text: errorText(e) });
      else setError(key, errorText(e));
      return false;
    }
  }
  const leave = (key: string) => {
    const id = idOf(key);
    const text = id && changes.typed(props.own, id);
    if (!id || text === undefined) return;
    void run(key, () => changes.saveName(id, text!).catch((e) => {
      throw left && !(e instanceof Superseded) ? new Error(`${quoted(text!)} wasn't saved. ${errorText(e)}`) : e;
    }));
  };
  const leaveAll = () => { for (const { key } of rows()) leave(key); };
  const hidden = () => { if (document.hidden) leaveAll(); };
  document.addEventListener("visibilitychange", hidden);
  onCleanup(() => {
    document.removeEventListener("visibilitychange", hidden);
    left = true;
    leaveAll();
  });

  // Why a change wasn't made is still said when its row goes, as after a move
  // of a field that another device just removed.
  createEffect(on(rows, () => {
    for (const [key, text] of Object.entries(errors())) {
      if (idOf(key)) continue;
      setError(key, "");
      notice({ kind: "failed", text });
    }
  }));
  // What was typed over the name of a field that is removed goes with it.
  createEffect(on(() => props.own, (own) => {
    for (const [id, text] of Object.entries(changes.edits().names)) {
      if (fieldNow(own, id)) continue;
      const { [id]: _, ...names } = changes.edits().names;
      changes.edit({ names });
      notice({ kind: "warning", text: `${quoted(fieldName(own, id))} was removed from ${quoted(own.name)}, so ${quoted(text)} wasn't saved.` });
    }
  }));

  const full = () => props.own.order.length >= MAX_FIELDS;
  const adding = () => changes.edits().add ?? { name: "", type: "text" as const };
  const setAdding = (change: Partial<{ name: string; type: OwnKind }>) => {
    const next = { ...adding(), ...change };
    changes.edit({ add: next.name ? next : undefined });
  };
  async function add(name: string) {
    if (off()) return OFFLINE;
    try {
      await changes.add(name, adding().type);
    } catch (e) {
      if (left && !(e instanceof Superseded)) notice({ kind: "failed", text: `${quoted(name)} wasn't added. ${errorText(e)}` });
      return errorText(e);
    }
    if (oneLine(adding().name) === oneLine(name)) setAdding({ name: "" });
    return null;
  }

  // The one that goes last comes first. What a change of a type left behind
  // isn't listed: choosing that type again puts it back.
  const removed = createMemo(() => Object.keys(props.own.removed).filter((id) => props.own.removed[id]!.property && !props.own.removed[id]!.into)
    .sort((a, b) => (props.own.removed[b]!.at ?? "").localeCompare(props.own.removed[a]!.at ?? "")), [], { equals: (a, b) => a.join() === b.join() });

  return (
    <div class="own-fields" data-own-fields={props.own.id} ref={page}>
      <button type="button" class="ext-back" onClick={() => props.show("", true)}><span>{props.own.name}</span></button>
      <header class="own-head"><h1>Fields of <bdi>{props.own.name}</bdi></h1></header>
      <FieldRows rows={shown()} types={TYPES} off={off()}
        onText={(key, text) => { const id = idOf(key); setError(key, ""); if (id) changes.type(props.own, id, text); }}
        onLeave={leave}
        onEscape={(key) => { const id = idOf(key); setError(key, ""); if (id) changes.type(props.own, id, null); }}
        onType={(key, kind) => run(key, (id) => changes.retype(id, kind as OwnKind))}
        onMove={(key, by) => run(key, (id) => changes.move(id, by))}
        onRemove={(key) => run(key, (id) => changes.remove(id))}
        after={() => page.querySelector<HTMLElement>(".add-row input")} />
      <Show when={!full() || adding().name} fallback={<p class="hint">{props.own.name} has {MAX_FIELDS} fields already</p>}>
        <AddRow label="New field" initial={adding().name} onText={(name) => setAdding({ name })} onAdd={add}
          details={() => (
            <select class="field-type" aria-label="Type of the new field" onChange={(e) => setAdding({ type: e.currentTarget.value as OwnKind })}>
              <For each={TYPES}>{(t) => <option value={t.value} selected={t.value === adding().type}>{t.label}</option>}</For>
            </select>
          )} />
      </Show>
      <Show when={removed().length}>
        <details class="token-group">
          <summary>Removed fields ({removed().length})</summary>
          <For each={removed()}>{(id) => (
            <div class="ext-repeat own-removed" data-id={id}>
              <div><span dir="auto">{fieldName(props.own, id)}</span><span class="hint">Goes {inDays(daysLeft(props.own, id) ?? 0)}</span></div>
              <Button size="sm" variant="outline" aria-label={`Put back ${fieldName(props.own, id)}`} disabled={!!off() || full()} title={off()}
                onClick={() => void attempt(() => changes.putBack(id))}>Put back</Button>
            </div>
          )}</For>
        </details>
      </Show>
    </div>
  );
}
