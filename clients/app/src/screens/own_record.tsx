// One record of a collection made without an extension (extensions/own.ts): a
// field for each of its fields. An old record saves each as it is left, and a
// new one when its button is pressed.
import { batch, createEffect, createMemo, createResource, createSignal, createUniqueId, For, Match, on, onCleanup, Show, Switch, type JSX } from "solid-js";
import { Ellipsis, Trash2 } from "lucide-solid";
import { ApiError } from "../api";
import { ActionMenuItems } from "../actions/menu";
import { keysFor, type StoredRecord } from "../collection_keys";
import { hostFor } from "../extensions/hosts";
import { movedFields, OWN_RECORDS, OWN_VIEW, ownKind, type OwnCollection } from "../extensions/own";
import { viewRoute } from "../ext_routes";
import { replaceHash } from "../history_nav";
import { keptEdits } from "../kept_edits";
import { fitText } from "../lib/fit_text";
import { attempt, EditedSince, errorText, notice, NOTHING, Refused, undoNote } from "../notify";
import { todayOf } from "../needs";
import { useStore } from "../solid";
import type { Store } from "../store";
import { allRecords, isPerson, personNames } from "../views/generic/sources";
import { Button } from "~/ui/button";
import { ChipCombobox } from "~/ui/chip-combobox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { IconButton } from "~/ui/icon-button";
import { LoadState } from "./load_state";
import { openRecord } from "./open_reference";
import { LinkedFrom, refParts } from "./record_links_field";
import { FormActions } from "./settings/row";
import { Field } from "./shared_fields";
import type { Nav } from "./shell";
import { DateButton } from "./when_field";

type Data = Record<string, unknown>;
type Property = Record<string, unknown>;
type Drafts = Record<string, string>;
// What was typed and not saved yet, by field, with the value that each was
// typed over, and for a new record its id, so that a second try after a lost
// answer doesn't make it twice.
interface Edits { drafts: Drafts; over: Data; id: string }

// Every page of a record reads what is kept again once one changes it, and
// saves behind the others: a save goes on after its page was left.
const [turns, setTurns] = createSignal(0);
const saves = new Map<string, Promise<unknown>>();

const TITLE = "title";
const DAY = /^\d{4}-\d\d-\d\d$/;
// More digits than a number keeps.
const DIGITS = 15;
const PEOPLE = "people";

const quoted = (text: string) => { const line = [...text.trim().replace(/\s+/g, " ")]; return `“${line.length > 60 ? `${line.slice(0, 57).join("")}...` : line.join("")}”`; };
const filled = (data: Data | undefined) => Object.fromEntries(Object.entries(data ?? {}).filter(([, value]) => value != null));
const sameData = (a: Data, b: Data) => Object.keys({ ...a, ...b }).every((id) => a[id] === b[id]);

const isDay = (text: string) => {
  if (!DAY.test(text)) return false;
  const day = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === text;
};

// A number as it is typed. "1,5" is one and a half, but "1,500" can be read in
// two ways, so it isn't guessed.
function numberOf(text: string): number | null {
  const plain = /^-?\d+,\d+$/.test(text) && !/,\d{3}$/.test(text) ? text.replace(",", ".") : text;
  if (!/^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(plain)) return null;
  if (plain.replace(/e.*$/i, "").replace(/\D/g, "").replace(/^0+/, "").length > DIGITS) return null;
  const number = Number(plain);
  return Number.isFinite(number) ? number : null;
}

export function OwnRecord(props: {
  store: Store; nav: Nav; own: OwnCollection; main: boolean;
  // Null for a new one.
  record: string | null;
  show: (path: string, keep?: boolean) => void;
}) {
  const store = useStore(props.store);
  const host = () => hostFor(props.store)!;
  const fresh = props.record === null;
  const kept = keptEdits<Edits>(props.store, "record");
  const key = `${props.own.id}/${props.record ?? "new"}`;
  const id = props.record ?? kept.get(key)?.id ?? crypto.randomUUID();
  const drafts = (): Drafts => (turns(), kept.get(key)?.drafts ?? {});
  const setDrafts = (change: (now: Drafts) => Drafts, saved: Data = {}) => {
    const next = change(drafts());
    const over = Object.fromEntries(Object.keys(next).map((field) => [field, field in saved ? saved[field] : typedOver(field)]));
    kept.set(key, Object.keys(next).length ? { drafts: next, over, id } : null);
    setTurns((n) => n + 1);
  };
  const [errors, setErrors] = createSignal<Record<string, string>>({});
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal("");
  // Deleted, added or cancelled here: nothing of it is kept or saved any more.
  let done = false;
  const { generation } = props.store;
  let left = false;
  const finish = () => { done = true; setDrafts(() => ({})); };

  // `null` once it is known to be gone.
  const version = createMemo(() => store().extensionRecordsVersion);
  const online = createMemo(() => !store().offline);
  const [row, { mutate, refetch }] = createResource(() => [version(), online()] as const, async (_, { value }: { value: StoredRecord | null | undefined }): Promise<StoredRecord | null> => {
    // One that can't be read again just now stays as it was.
    if (!fresh) return host().record(props.own.id, OWN_RECORDS, id).catch((e) => { if (value) return value; throw e; });
    // Says at once why an encrypted collection takes no record.
    if (props.own.key_version != null && !keysFor(props.store).holds(props.own.id, OWN_RECORDS)) await host().collectionRecords(props.own.id, OWN_RECORDS, { limit: 1 });
    return null;
  });
  const loaded = () => (row.error ? undefined : row.latest);
  const data = (): Data => loaded()?.data ?? {};
  const typedOver = (field: string) => { const over = kept.get(key)?.over ?? {}; return field in over ? over[field] : data()[field] ?? null; };
  const gone = () => !fresh && row.state === "ready" && row() === null;

  const property = (field: string): Property | undefined => props.own.schema.properties[field] ?? props.own.removed?.[field]?.property;
  const kindOf = (field: string) => ownKind(property(field));
  const label = (field: string) => String(property(field)?.title ?? field);

  // People: who can be chosen, by the words that name each, and what the
  // person that a field links is called.
  const personal = createMemo(() => props.own.order.some((field) => kindOf(field) === "person"));
  const running = createMemo(() => (store(), host().running.has(PEOPLE)));
  const [people] = createResource(() => personal() && ([running(), version()] as const), () => allRecords(props.store, PEOPLE, PEOPLE).catch(() => []), { initialValue: [] });
  const choices = createMemo(() => {
    const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
    const found = new Map<string, string>();
    const listed = people.latest.filter((p) => text(p.data?.name) && !p.data?.archived);
    const names = listed.map((p) => text(p.data!.name));
    listed.forEach((p, i) => {
      const twice = names.filter((name) => name === names[i]).length > 1;
      const more = text(p.data!.company) || text(p.data!.nickname);
      let name = twice && more ? `${names[i]} (${more})` : names[i]!;
      if (twice) for (let n = 2; found.has(name); n++) name = `${names[i]} (${n})`;
      found.set(name, `${PEOPLE}/${p.id}`);
    });
    return found;
  });
  const links = createMemo(() => props.own.order.map((field) => data()[field]).filter(isPerson), [], { equals: (a, b) => a.join() === b.join() });
  const [names] = createResource(() => links().length > 0 && ([links(), running(), version()] as const), ([refs]) => personNames(props.store, refs));
  const personText = (ref: string) => [...choices()].find(([, person]) => person === ref)?.[0] ?? names.latest?.get(ref) ?? "";
  const personOf = (text: string) => {
    const exact = choices().get(text);
    if (exact) return exact;
    const near = [...choices()].filter(([name]) => name.toLowerCase() === text.toLowerCase());
    return near.length === 1 ? near[0]![1] : undefined;
  };

  // A field's saved value and what is typed over it, as text.
  const savedText = (field: string) => {
    const value = data()[field];
    if (value == null) return "";
    return kindOf(field) === "person" && isPerson(value) ? personText(value) : String(value);
  };
  const shown = (field: string) => drafts()[field] ?? savedText(field);
  const type = (field: string, text: string) => batch(() => {
    setDrafts((now) => ({ ...now, [field]: text }));
    setError(field, "");
  });
  const drop = (field: string) => batch(() => {
    setDrafts(({ [field]: _, ...rest }) => rest);
    setError(field, "");
  });
  const setError = (field: string, text: string) => setErrors(({ [field]: _, ...rest }) => (text ? { ...rest, [field]: text } : rest));

  // What the typed text is as a value of the field, or what is wrong with it.
  function read(field: string, text: string): { value: unknown } | { wrong: string } {
    const words = text.trim();
    const name = label(field);
    const most = Number(property(field)?.maxLength) || Infinity;
    if (!words) return field === TITLE ? { wrong: `${name} can't be blank` } : { value: null };
    switch (kindOf(field)) {
      case "checkbox": return { value: words === "true" };
      case "date": return isDay(words) ? { value: words } : { wrong: `${name} must be a date` };
      case "number": {
        const number = numberOf(words);
        return number === null ? { wrong: `${name} must be a number like 1500 or 1.5` } : { value: number };
      }
      case "person": {
        const person = personOf(words);
        if (person) return { value: person };
        break;
      }
      case "text": break;
    }
    return [...text].length > most ? { wrong: `${name} can have at most ${most} characters` } : { value: kindOf(field) === "person" ? words : text };
  }

  // Saves one after another, so an earlier one never comes last.
  const queued = <T,>(run: () => Promise<T>) => {
    const mine = (saves.get(id) ?? Promise.resolve()).then(run);
    const over = mine.catch(() => {}).then(() => { if (saves.get(id) === over) saves.delete(id); });
    saves.set(id, over);
    return mine;
  };
  const write = (field: string, value: unknown) => host().updateRecord(props.own.id, OWN_RECORDS, id, { [field]: value });
  // Puts `to` back where the field still has `from`.
  const turn = (field: string, from: unknown, to: unknown, verb: "undo" | "redo") => async () => {
    const now = await host().record(props.own.id, OWN_RECORDS, id);
    if (!now) throw new Refused(`This ${props.own.singular} was deleted.`);
    if ((now.data?.[field] ?? null) !== from) throw new EditedSince(verb);
    await write(field, to);
  };

  // Saves what is typed in a field, and only that field.
  function commit(field: string) {
    const text = drafts()[field];
    if (fresh || done || text === undefined) return;
    const found = read(field, text);
    const name = label(field);
    const failed = (why: string) => {
      if (drafts()[field] === text) setError(field, why);
      if (left) notice({ kind: "failed", text: `${quoted(name)} wasn't saved. ${why}` });
    };
    if ("wrong" in found) return failed(found.wrong);
    const { value } = found;
    void queued(async () => {
      // Another workspace, or signed out.
      if (props.store.stale(generation)) return;
      // Saved, put back or typed on since.
      if (drafts()[field] !== text) return;
      // A tab that is being closed has no time to ask first.
      const now = document.hidden ? null : await host().record(props.own.id, OWN_RECORDS, id).catch(() => null);
      if (now) mutate(now);
      const was = data()[field] ?? null;
      // An unlinked name that only looks like the link's isn't a change.
      if (was === value || text === savedText(field)) { if (drafts()[field] === text) drop(field); return; }
      const words = kindOf(field) === "checkbox" ? "" : savedText(field);
      const newer = was === null || was === typedOver(field) ? "" : ` in place of ${words ? quoted(words) : "a newer value"}`;
      try {
        await write(field, value);
      } catch (e) {
        return failed(errorText(e));
      }
      batch(() => {
        mutate((now) => now && { ...now, data: { ...now.data, [field]: value } });
        if (drafts()[field] === text) drop(field);
        else setDrafts((now) => now, { [field]: value });
      });
      // One that was removed meanwhile has said so.
      if (field in props.own.schema.properties) undoNote(`Saved ${quoted(name)}${newer}`, turn(field, value, was, "undo"), turn(field, was, value, "redo"));
    });
  }
  const commitAll = () => { for (const field of Object.keys(drafts())) commit(field); };
  const hidden = () => { if (document.hidden) commitAll(); };
  document.addEventListener("visibilitychange", hidden);
  onCleanup(() => {
    document.removeEventListener("visibilitychange", hidden);
    left = true;
    commitAll();
  });

  // What is typed in a field that gets another type goes on in the new one.
  // What was typed in one that is removed is saved out of sight with it.
  let form: HTMLFormElement | undefined;
  createEffect(on(() => props.own, (own, before) => {
    const moved = movedFields(own);
    for (const [field, text] of Object.entries(drafts())) {
      if (field in own.schema.properties) continue;
      const now = moved[field];
      const typing = form?.querySelector(`[data-field="${field}"]`)?.contains(document.activeElement);
      if (now) {
        batch(() => { drop(field); if (drafts()[now] === undefined) type(now, text); });
        if (typing || (before && document.activeElement === document.body)) queueMicrotask(() => control(now)?.focus());
      } else {
        notice({ kind: "warning", text: `${quoted(label(field))} was removed from ${quoted(own.name)}.` });
        commit(field);
      }
    }
  }));
  const control = (field: string) => form?.querySelector<HTMLElement>(`[data-field="${CSS.escape(field)}"] :is(input, textarea)`);

  async function add() {
    if (busy()) return;
    const values: Data = {};
    const wrong: Record<string, string> = {};
    for (const field of new Set([...props.own.order, ...Object.keys(drafts())])) {
      if (!property(field)) continue;
      const found = read(field, drafts()[field] ?? "");
      if ("wrong" in found) wrong[field] = found.wrong;
      else if (found.value !== null) values[field] = found.value;
    }
    const sent = drafts();
    setErrors(wrong);
    setProblem("");
    const first = props.own.order.find((field) => wrong[field]);
    if (first) return void control(first)?.focus();
    setBusy(true);
    try {
      const make = () => host().createRecord(props.own.id, OWN_RECORDS, values, id);
      await make().then((made) => { if (!made) throw new Error(host().ownMissing()); }).catch(async (e) => {
        if (!(e instanceof ApiError && e.status === 409 && !e.data?.fields_changed)) throw e;
        // The first try reached the server and its answer didn't come back.
        // What was typed since goes over it.
        await host().updateRecord(props.own.id, OWN_RECORDS, id, { ...Object.fromEntries(props.own.order.map((field) => [field, null])), ...values });
      });
      const made = filled((await host().record(props.own.id, OWN_RECORDS, id).catch(() => null))?.data ?? values);
      const { own } = props;
      const route = viewRoute(own.id, OWN_VIEW, id);
      undoNote(`Added ${quoted(String(values[TITLE]))}`, async () => {
        const now = await host().record(own.id, OWN_RECORDS, id);
        if (!now) return NOTHING;
        if (!sameData(made, filled(now.data))) throw new EditedSince("undo");
        await host().deleteRecord(own.id, OWN_RECORDS, id);
        if (location.hash === `#/${route}`) replaceHash(viewRoute(own.id, OWN_VIEW));
      }, () => host().createRecord(own.id, OWN_RECORDS, made, id));
      // What was typed while it was added waits on the record's page.
      const since = Object.fromEntries(Object.entries(drafts()).filter(([field, text]) => sent[field] !== text));
      finish();
      if (Object.keys(since).length) kept.set(`${own.id}/${id}`, { drafts: since, over: Object.fromEntries(Object.keys(since).map((field) => [field, values[field] ?? null])), id });
      if (!left) props.show(id);
    } catch (e) {
      setProblem(errorText(e));
      if (left) notice({ kind: "failed", text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  const remove = () => attempt(() => queued(async () => {
    const { own } = props;
    const was = await host().record(own.id, OWN_RECORDS, id);
    if (was) {
      const destroy = () => host().deleteRecord(own.id, OWN_RECORDS, id);
      await destroy();
      undoNote(`Deleted ${quoted(title(was.data))}`, () => host().createRecord(own.id, OWN_RECORDS, filled(was.data), id, was.tags), destroy);
    }
    finish();
    props.show("");
  }));

  const title = (of: Data | undefined) => { const text = of?.[TITLE]; return typeof text === "string" && text.trim() ? text : "Untitled"; };
  const base = createUniqueId();
  const fieldId = (field: string) => `own-${base}-${field}`;

  const input = (field: string): JSX.Element => {
    const text = createMemo(() => shown(field));
    const attrs = () => ({ "aria-invalid": errors()[field] ? true : undefined, "aria-describedby": errors()[field] ? `${fieldId(field)}-error` : undefined }) as const;
    const day = () => (isDay(text()) ? text() : "");
    const linked = () => { const value = drafts()[field] === undefined ? data()[field] : personOf(drafts()[field]!); return isPerson(value) && !["Deleted person", ""].includes(personText(value)) ? value : null; };
    return (
      <Switch fallback={
        <textarea id={fieldId(field)} rows="1" class="field-sizing-content" dir="auto" autofocus={fresh && field === TITLE} aria-required={field === TITLE || undefined} {...attrs()} value={text()}
          ref={(el) => createEffect(() => { text(); queueMicrotask(() => fitText(el)); })} onInput={(e) => type(field, e.currentTarget.value)} />
      }>
        <Match when={kindOf(field) === "checkbox"}>
          <input id={fieldId(field)} type="checkbox" checked={text() === "true"} {...attrs()} onChange={(e) => { type(field, String(e.currentTarget.checked)); commit(field); }} />
        </Match>
        <Match when={kindOf(field) === "number"}>
          <input id={fieldId(field)} type="text" autocomplete="off" {...attrs()} value={text()} onInput={(e) => type(field, e.currentTarget.value)} />
        </Match>
        <Match when={kindOf(field) === "date"}>
          <div class="erow"><div class="line">
            <DateButton id={fieldId(field)} label={label(field)} empty={text() || "No date"} value={day()} onPick={(day) => type(field, day)} onClear={() => { type(field, ""); commit(field); }} />
            <Show when={property(field)?.["x-due"] && day() && day() < todayOf(store())}><span class="own-late">Late</span></Show>
          </div></div>
        </Match>
        <Match when={kindOf(field) === "person"}>
          <div class="own-person">
            <ChipCombobox id={fieldId(field)} options={[...choices().keys()].sort((a, b) => a.localeCompare(b))} value={text() ? [text()] : []} onChange={(values) => type(field, values[0] ?? "")} />
            <Show when={linked()}>{(ref) => <Button size="sm" variant="outline" aria-label={`Open ${personText(ref())}`} onClick={() => open(ref())}>Open</Button>}</Show>
          </div>
        </Match>
      </Switch>
    );
  };
  const open = (ref: string) => { const parts = refParts(ref); if (parts) void openRecord(props.store, props.nav, ...parts); };

  // Escape puts back what is saved, and Enter saves. A list of names or a
  // date takes its own first.
  const keydown = (field: string, e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing) return;
    if (e.key === "Escape" && !fresh && drafts()[field] !== undefined) {
      e.preventDefault();
      e.stopPropagation();
      drop(field);
    } else if (e.key === "Enter" && !e.shiftKey && !e.altKey && e.target instanceof Element && e.target.matches("input:not([type=checkbox]), textarea")) {
      e.preventDefault();
      if (fresh) void add();
      else commit(field);
    }
  };

  const fields = () => (
    <For each={props.own.order}>{(field) => (
      <div data-field={field} onKeyDown={(e) => keydown(field, e)} onFocusOut={() => commit(field)}>
        <Field id={fieldId(field)} label={label(field)} class={kindOf(field) === "checkbox" ? "own-check" : ""}
          after={<Show when={errors()[field]}><span class="error" id={`${fieldId(field)}-error`} role="alert">{errors()[field]}</span></Show>}>
          {input(field)}
        </Field>
      </div>
    )}</For>
  );
  const unsaved = () => Object.keys(drafts()).length > 0;

  return (
    <>
      <button type="button" class="ext-back" onClick={() => props.show("", true)}><span>{props.own.name}</span></button>
      <header class="own-head">
        <h1 dir="auto">{fresh ? `New ${props.own.singular}` : loaded() ? title(data()) : gone() ? `This ${props.own.singular} was deleted` : ""}</h1>
        <Show when={loaded()}>
          <div class="actions">
            <DropdownMenu placement="bottom-end">
              <DropdownMenuTrigger as={IconButton} label="More actions"><Ellipsis size={16} aria-hidden="true" /></DropdownMenuTrigger>
              <DropdownMenuContent sheet={title(data())}><ActionMenuItems entries={() => [{ label: "Delete", glyph: Trash2, danger: true, run: () => void remove() }]} /></DropdownMenuContent>
            </DropdownMenu>
          </div>
        </Show>
      </header>
      <Show when={row.error}><LoadState error={errorText(row.error)} retry={() => void refetch()} /></Show>
      <Show when={fresh ? !row.error || unsaved() : loaded() || (gone() && unsaved())} fallback={<Show when={!row.error && !gone()}><LoadState retry={() => void refetch()} /></Show>}>
        <form ref={form} class="own-record" novalidate onSubmit={(e) => { e.preventDefault(); if (fresh) void add(); }}>
          {fields()}
          <Show when={problem()}><p class="error" role="alert">{problem()}</p></Show>
          <Show when={fresh}><FormActions submit={`Add ${props.own.singular}`} onCancel={() => { finish(); props.show(""); }} /></Show>
        </form>
        <Show when={loaded()}><LinkedFrom store={props.store} self={`${props.own.id}/${id}`} onOpen={open} /></Show>
      </Show>
    </>
  );
}
