// "Same person?" in Needs you, and in the dialog of "Merge with…"
// (merge_with.tsx): which of two records to keep, each value where they differ,
// and Merge or "Not the same" (same_person.ts).
import { createMemo, createResource, createSignal, createUniqueId, For, Show, untrack, type JSX } from "solid-js";
import type { Store } from "../store";
import { ApiError } from "../api";
import { hostFor } from "../extensions/hosts";
import type { ExtensionHost } from "../extensions/host";
import { fieldWord } from "../field_labels";
import { samePairs, type Decided } from "../needs";
import { attempt, NOTHING, silentUndo } from "../notify";
import { words, wordsOf } from "../record_words";
import { differing, merge, noteCounts, preview, setApart, undoMerge, type Asked, type Data } from "../same_person";
import { useStore } from "../solid";
import { wasmRuns } from "../wasm_runs";
import { Button } from "~/ui/button";
import "../styles/same_person.css";

// What a record's page in People calls them.
const LABELS: Record<string, string> = {
  close: "To you", how_met: "How you met", next_time: "Next time", stay_in_touch_days: "Stay in touch every", page_id: "Note", part_of: "Part of"
};
// Not a detail that anyone knows a record by, or shown as the question itself.
export const UNSHOWN = new Set(["name", "kind", "archived", "favorite"]);
const CONTACTS = [["email", "Email", "Emails"], ["phone", "Phone", "Phones"], ["address", "Address", "Addresses"]] as const;

export const labelOf = (field: string) => LABELS[field] ?? fieldWord(field).replace(/^./, (c) => c.toUpperCase());
const some = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

// A detail that needs no choice. `first`: shown without asking for more.
interface Detail { label: string; lines: string[]; photo?: string; first?: boolean }

// `asked`: the two of a dialog, which are in no list. `failed`: they are to be
// read again.
export default function SamePersonCard(props: { store: Store; id: string; asked?: Asked; primary: boolean; compact: boolean; ref?: (el: HTMLElement) => void; done: Decided; failed?: () => void }) {
  const store = useStore(props.store);
  const find = () => props.asked ?? samePairs(props.store).find((p) => p.key === props.id) as Asked | undefined;
  // Drawn a moment longer than the pair is listed.
  const asked = createMemo((was: Asked) => find() ?? was, untrack(find)!);
  // Which of the two is kept, and the fields that the other one gives.
  const [keep, setKeep] = createSignal(0);
  const [picked, setPicked] = createSignal<string[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [all, setAll] = createSignal(false);
  const [rules] = createResource(wasmRuns);
  const [notes] = createResource(() => noteCounts(untrack(asked), props.store));
  const merged = createMemo<Data>(() => (rules.state === "ready" ? preview(rules()!, asked(), keep(), picked()) : asked().halves[keep()]!.data));
  const differ = createMemo(() => differing(asked()).filter((field) => !UNSHOWN.has(field)));
  const kind = () => asked().title.slice(0, asked().title.indexOf("?") + 1);
  const name = (i: number) => words(asked().halves[i]!.data.name) || "Untitled";
  const about = (i: number) => {
    const { open, about: [added, ...rest] } = asked().halves[i]!, linked = notes.state === "ready" ? notes()[i] : 0;
    return [added, open && some(open, "open task"), linked && some(linked, "note"), ...rest].filter(Boolean).join(", ");
  };
  const at = (field: string) => (picked().includes(field) ? 1 - keep() : keep());
  // Choosing a record chooses its values too.
  const choose = (i: number) => { setKeep(i); setPicked([]); };
  const pick = (field: string, i: number) => setPicked((was) => [...was.filter((f) => f !== field), ...(i === keep() ? [] : [field])]);

  const details = createMemo(() => asked().order.filter((f) => !UNSHOWN.has(f) && !differ().includes(f)).flatMap((field): Detail[] => {
    const value = merged()[field];
    if (field === "photo") return value ? [{ label: labelOf(field), lines: [], photo: String(value) }] : [];
    const { names } = asked();
    if (field === "contacts") {
      const of = (value ?? []) as { type: string }[];
      return CONTACTS.flatMap(([type, one, many]) => {
        const lines = of.filter((c) => c.type === type).map((c) => words(c));
        return lines.length ? [{ label: lines.length > 1 ? many : one, lines, first: true }] : [];
      });
    }
    const lines = (Array.isArray(value) ? value.map((item) => words(item, names)) : [wordsOf(field, value, names)]).filter(Boolean);
    return lines.length ? [{ label: labelOf(field), lines, first: field === "email" || field === "phone" }] : [];
  }));
  const tasks = (): Detail[] => {
    const { halves } = asked(), open = halves[0].open + halves[1].open, done = halves[0].done + halves[1].done;
    if (!open && !done) return [];
    return [{ label: "Tasks", lines: [`${open ? some(open, "open task") : some(done, "done task")}${halves[1 - keep()]!.todoist ? ", also moved in Todoist" : ""}`] }];
  };
  const tags = (): Detail[] => {
    const both = new Set(asked().halves.flatMap((half) => half.tags));
    return both.size ? [{ label: "Tags", lines: [[...both].map((tag) => `#${tag}`).join(", ")] }] : [];
  };
  // Beside the timeline the card has little room.
  const first = createMemo(() => [...tasks(), ...details().filter((d) => d.first && !props.compact)]);
  const more = createMemo(() => [...details().filter((d) => !d.first || props.compact), ...tags()]);

  const decide = async (work: (asked: Asked) => Promise<() => void>) => {
    const pair = asked();
    setBusy(true);
    try { if (!await attempt(async () => (await work(pair))())) props.failed?.(); } finally { setBusy(false); }
  };
  const { store: own, done } = props;
  const accept = () => decide(async (pair) => {
    const made = await merge(own, pair, keep(), picked());
    // Also with Ctrl+Z, once this line has gone with the page.
    let undone = false;
    const back = async () => {
      if (undone) return NOTHING;
      await undoMerge(own, pair, made.id);
      undone = true;
    };
    const label = (id: string) => pair.halves.find((half) => half.id === id)!.label;
    const text = `Merged ${label(made.from_id)} into ${label(made.into_id)}`;
    const undo = silentUndo(text, back);
    return () => done(text, props.asked ? undo : back, () => !undone);
  });
  const apart = () => decide(async (pair) => {
    await setApart(own, pair, true);
    return () => done(`Kept separate: ${pair.halves[0].label} and ${pair.halves[1].label}`, () => setApart(own, pair, false));
  });
  const off = () => busy() || store().offline || rules.state !== "ready";

  const group = createUniqueId();
  const option = (of: string, i: number, on: () => boolean, set: () => void, content: JSX.Element) => (
    <label class="scope-option">
      <input type="radio" name={`${group}-${of}`} value={i} checked={on()} disabled={busy()} onChange={set} />
      <span class="stack">{content}</span>
    </label>
  );
  const row = (detail: Detail) => (
    <div>
      <dt>{detail.label}</dt>
      <dd>
        <Show when={detail.photo}>{(photo) => <Photo store={props.store} handle={photo()} alt="" />}</Show>
        <For each={detail.lines}>{(line) => <p>{line}</p>}</For>
      </dd>
    </div>
  );

  return (
    <section class="needs-card same-card" data-need tabindex="-1" aria-label={asked().title} aria-busy={busy()} ref={props.ref}>
      <div>
        <h3 class="needs-question">{kind()}</h3>
        <Show when={asked().reason}>{(reason) => <p class="needs-why">{reason()}</p>}</Show>
      </div>
      <fieldset class="scope-choice same-names">
        <legend>Name to keep</legend>
        <For each={[0, 1]}>{(i) => option("record", i, () => keep() === i, () => choose(i), <>
          <span class="same-name">{name(i)}</span>
          <Show when={about(i)}><span class="muted">{about(i)}</span></Show>
        </>)}</For>
      </fieldset>
      <Show when={differ().length + first().length + (all() ? more().length : 0)}>
        <dl class="same-fields">
          <For each={differ()}>{(field) => (
            <div>
              <dt>{labelOf(field)}</dt>
              <dd class="scope-choice" role="radiogroup" aria-label={labelOf(field)}>
                <For each={[0, 1]}>{(i) => option(field, i, () => at(field) === i, () => pick(field, i),
                  <Show when={field === "photo"} fallback={wordsOf(field, asked().halves[i]!.data[field], asked().names)}>
                    <Photo store={props.store} handle={String(asked().halves[i]!.data[field])} alt={`Photo of ${asked().halves[i]!.label}`} />
                  </Show>)}</For>
              </dd>
            </div>
          )}</For>
          <For each={first()}>{row}</For>
          <Show when={all()}><For each={more()}>{row}</For></Show>
        </dl>
      </Show>
      <Show when={more().length}><Button variant="link" size="sm" tone="quiet" class="same-more" aria-expanded={all()} onClick={() => setAll(!all())}>{all() ? "Show less" : `Show ${more().length} more`}</Button></Show>
      <div class="needs-actions">
        <Button size="sm" variant={props.primary ? "default" : "outline"} data-key="a" disabled={off()} onClick={() => void accept()}>Merge</Button>
        <Show when={asked().reason}><Button size="sm" variant="ghost" data-key="d" disabled={off()} onClick={() => void apart()}>Not the same</Button></Show>
        <Show when={store().offline}><span class="needs-why" role="status">Connect to merge</span></Show>
      </div>
    </section>
  );
}

function Photo(props: { store: Store; handle: string; alt: string }) {
  const [src] = createResource(() => props.handle, (handle) => (hostFor(props.store) as ExtensionHost).image("people", handle, 96).catch((e) => { if (!(e instanceof ApiError)) console.warn(e); return ""; }));
  return <Show when={src.state === "ready" && src()} fallback={props.alt}>{(url) => <img class="same-photo" src={url()} alt={props.alt} />}</Show>;
}
