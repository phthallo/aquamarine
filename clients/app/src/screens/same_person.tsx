// "Same person?" in Needs you: two records as the one they would be, why they
// match, and Merge or "Not the same" (same_person.ts).
import { createMemo, createResource, createSignal, For, Show, untrack } from "solid-js";
import type { Store } from "../store";
import { ApiError } from "../api";
import { hostFor } from "../extensions/hosts";
import type { ExtensionHost } from "../extensions/host";
import { fieldWord } from "../field_labels";
import { fmtDayMonth, fmtFullDate, titleDay } from "../format";
import { samePairs, type Decided } from "../needs";
import { attempt, NOTHING, silentUndo } from "../notify";
import { differing, merge, preview, setApart, undoMerge, type Asked, type Data } from "../same_person";
import { useStore } from "../solid";
import { wasmRuns } from "../wasm_runs";
import { Button } from "~/ui/button";
import "../styles/same_person.css";

// Fields beside the timeline, where the card has little room.
const FEW = 2;
// What a record's page in People calls them.
const LABELS: Record<string, string> = {
  close: "To you", how_met: "How you met", next_time: "Next time", stay_in_touch_days: "Stay in touch every", page_id: "Note", part_of: "Part of"
};
// Not a detail that anyone knows a record by.
const UNSHOWN = new Set(["kind", "archived", "favorite"]);

const labelOf = (field: string) => LABELS[field] ?? fieldWord(field).replace(/^./, (c) => c.toUpperCase());

export default function SamePersonCard(props: { store: Store; id: string; primary: boolean; compact: boolean; ref?: (el: HTMLElement) => void; done: Decided }) {
  const store = useStore(props.store);
  const find = () => samePairs(props.store).find((p) => p.key === props.id) as Asked | undefined;
  // Drawn a moment longer than the pair is listed.
  const asked = createMemo((was: Asked) => find() ?? was, untrack(find)!);
  const count = createMemo((was: number) => samePairs(props.store).length || was, 1);
  const [picked, setPicked] = createSignal<string[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [all, setAll] = createSignal(false);
  const [rules] = createResource(wasmRuns);
  const merged = createMemo<Data>(() => (rules.state === "ready" ? preview(rules()!, asked(), picked()) : asked().into.data));
  const differ = createMemo(() => differing(asked()));
  const name = () => String(merged().name ?? "").trim() || "Untitled";
  const kind = () => asked().title.slice(0, asked().title.indexOf("?") + 1);
  // First what the person can choose, then the rest of the record.
  const every = createMemo(() => {
    const shown = asked().order.filter((f) => f !== "name" && !UNSHOWN.has(f) && !differ().includes(f) && words(merged()[f], asked()));
    return [...asked().order.filter((f) => differ().includes(f)), ...shown];
  });
  const fields = () => (props.compact && !all() ? every().slice(0, FEW) : every());
  const other = (field: string) => (picked().includes(field) ? asked().into : asked().from).data[field];
  const said = (field: string, value: unknown) => (field === "photo" ? "As shown" : field === "stay_in_touch_days" ? `${value} days` : words(value, asked()));
  const pick = (field: string) => setPicked((was) => (was.includes(field) ? was.filter((f) => f !== field) : [...was, field]));
  const moves = () => {
    const { tasks: n, todoist } = asked();
    return n ? `${n === 1 ? "1 task moves" : `${n} tasks move`} to it${todoist ? ", also in Todoist" : ""}` : "";
  };

  const decide = async (work: (asked: Asked) => Promise<() => void>) => {
    const pair = asked();
    setBusy(true);
    try { await attempt(async () => (await work(pair))()); } finally { setBusy(false); }
  };
  const names = (pair: Asked) => [pair.from, pair.into].map((side) => `“${String(side.data.name ?? "").trim() || "Untitled"}”`);
  const { store: own, done } = props;
  const accept = () => decide(async (pair) => {
    const kept = name();
    const id = await merge(own, pair, picked());
    // Also with Ctrl+Z, once this line has gone with the page.
    let undone = false;
    const back = async () => {
      if (undone) return NOTHING;
      await undoMerge(own, pair, id);
      undone = true;
    };
    const text = `Merged into “${kept}”`;
    silentUndo(text, back);
    return () => done(text, back, () => !undone);
  });
  const apart = () => decide(async (pair) => {
    await setApart(own, pair, true);
    return () => done(`Not the same: ${names(pair).join(" and ")}`, () => setApart(own, pair, false));
  });
  const off = () => busy() || store().offline || rules.state !== "ready";

  return (
    <section class="needs-card same-card" data-need tabindex="-1" aria-label={asked().title} aria-busy={busy()} ref={props.ref}>
      <div class="same-head">
        <h3 class="needs-question">{kind()}</h3>
        <Show when={count() > 1}><span class="same-count">1 of {count()}</span></Show>
      </div>
      <div class="same-head">
        <Show when={merged().photo}>{(photo) => <Photo store={props.store} handle={String(photo())} />}</Show>
        <div class="same-who">
          <p class="same-name">{name()}</p>
          <p class="needs-why">{asked().why}</p>
          <Show when={moves()}><p class="needs-why">{moves()}</p></Show>
        </div>
      </div>
      <Show when={fields().length}>
        <dl class="same-fields">
          <For each={fields()}>{(field) => (
            <div>
              <dt>{labelOf(field)}</dt>
              <dd>
                <span class="same-value">{said(field, merged()[field])}</span>
                <Show when={differ().includes(field)}>
                  <Button variant="outline" size="sm" disabled={busy()} onClick={() => pick(field)}>
                    <span class="same-other">{field === "photo" ? "Use the other photo" : `Use ${said(field, other(field))}`}</span>
                  </Button>
                </Show>
              </dd>
            </div>
          )}</For>
        </dl>
      </Show>
      <Show when={every().length > fields().length}><Button variant="link" size="sm" class="same-more" onClick={() => setAll(true)}>{every().length - fields().length} more</Button></Show>
      <div class="needs-actions">
        <Button size="sm" variant={props.primary ? "default" : "outline"} data-key="a" disabled={off()} onClick={() => void accept()}>Merge</Button>
        <Button size="sm" variant="ghost" data-key="d" disabled={off()} onClick={() => void apart()}>Not the same</Button>
        <Show when={store().offline}><span class="needs-why" role="status">Connect to merge</span></Show>
      </div>
    </section>
  );
}

function Photo(props: { store: Store; handle: string }) {
  const [src] = createResource(() => props.handle, (handle) => (hostFor(props.store) as ExtensionHost).image("people", handle, 96).catch((e) => { if (!(e instanceof ApiError)) console.warn(e); return ""; }));
  return <Show when={src()}>{(url) => <img class="same-photo" src={url()} alt="" />}</Show>;
}

// A day as "12 Apr 1990", or "12 Apr" for one without a year (`--04-12`).
function day(text: string) {
  const [, month, date] = /^--(\d{2})-(\d{2})$/.exec(text) ?? [];
  if (month) return fmtDayMonth(new Date(2000, Number(month) - 1, Number(date)), "day_month");
  const at = titleDay(text);
  return at ? fmtFullDate(at) : null;
}

// What a value says in plain words, on one line. A link to another record
// reads as that one's name.
function words(value: unknown, asked: Asked): string {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string") {
    const text = value.trim();
    return asked.names.get(text.slice(-36)) ?? day(text) ?? text.replace(/\s+/g, " ");
  }
  if (Array.isArray(value)) return value.map((item) => words(item, asked)).filter(Boolean).join(", ");
  if (value && typeof value === "object") {
    const { type: _type, network: _network, yearly: _yearly, ...said } = value as Data;
    return Object.values(said).map((part) => words(part, asked)).filter(Boolean).join(" ");
  }
  return value == null ? "" : String(value);
}
