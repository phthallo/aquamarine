import { createMemo, createResource, createSignal, onMount, Show } from "solid-js";
import { render } from "solid-js/web";
import type { Source } from "../views/generic/sources";
import type { ViewSource } from "../views/generic/types";
import { useStore } from "../solid";
import { filterWords } from "../filter_words";
import { wasmReady } from "../wasm";
import { filterLines, headingOf, listParts, nearChoices, sourceWords } from "../live_list_filter";
import { listWords } from "../live_list";
import { partFields } from "../views/generic/filter_chips";
import { FilterRow } from "~/ui/filter-row";
import { sameSource } from "../views/generic/types";
import { ListRows, sameJson, useList, type ListHost } from "./live_list";
import { TextField, TextFieldInput } from "~/ui/text-field";
import { Button } from "~/ui/button";
import { Chip } from "~/ui/chip";

type Values = Record<string, string>;
export interface ComposerHooks { insert: (text: string) => void; cancel: () => void }

// Makes a live list from a typed line. Nothing is in the note until Insert.
function ListComposer(props: ComposerHooks & { host: ListHost }) {
  const store = useStore(props.host.store);
  let root!: HTMLDivElement;
  let field!: HTMLInputElement;
  const [ready] = createResource(() => wasmReady.then(() => true));
  const [line, setLine] = createSignal("");
  const read = createMemo(() => (ready() && filterWords(store(), line())) || { source: { kind: "tasks" } as ViewSource, filter: {} as Values, unread: [] }, undefined, { equals: sameJson });
  const source = createMemo(() => read().source, undefined, { equals: sameSource });
  // What the chips changed, by part, with the value the line had then: a
  // chip wins until the line says something else about its part.
  const [picked, setPicked] = createSignal<Record<string, { line: string; value: string }>>({});
  const filter = createMemo((): Values => {
    const out = { ...read().filter };
    for (const [key, p] of Object.entries(picked())) if ((read().filter[key] ?? "") === p.line) out[key] = p.value;
    return out;
  }, undefined, { equals: sameJson });
  const change = (next: Values) => setPicked((now) => {
    const out = { ...now };
    for (const key of new Set([...Object.keys(next), ...Object.keys(filter())])) if ((next[key] ?? "") !== (filter()[key] ?? "")) out[key] = { line: read().filter[key] ?? "", value: next[key] ?? "" };
    return out;
  });
  onMount(() => { field.focus(); root.scrollIntoView?.({ block: "nearest" }); });

  // Takes a run of words out of the line, and sets the parts it stood for.
  const take = (run: { from: number; to: number }, values: Values) => {
    change({ ...filter(), ...values });
    setLine((now) => `${now.slice(0, run.from)}${now.slice(run.to)}`.replace(/\s+/g, " ").trim());
  };

  function Body(p: { source: ViewSource }) {
    const { source: from } = useList(props.host, p.source, () => ({ filter: filter(), unread: [] }));
    const lines = createMemo(() => ({ filter: filter(), unread: [] }));
    const parts = createMemo(() => listParts(store(), p.source, from().fields, from().tags(), [filter().project_id, filter().folder].filter(Boolean)), undefined, { equals: sameJson });
    const unread = createMemo(() => read().unread.map((run) => ({
      words: run.words,
      get actions() { return [
        ...nearChoices(parts(), run.words).map((near) => ({ label: near.words, run: () => take(run, { [near.key]: near.value }) })),
        ...(p.source.kind === "tasks" ? [{ label: `Contains “${run.words}”`, run: () => take(run, { text: run.words }) }] : []),
        { label: "Remove", run: () => take(run, {}) }
      ]; }
    })));
    const stopped = () => (read().unread.length ? `Not read: ${read().unread.map((run) => run.words).join(", ")}` : undefined);
    submit = () => {
      if (!ready()) return;
      if (stopped()) return root.querySelector<HTMLElement>(".chip[data-tone=warn]")?.focus();
      const name = (from() as Source).name;
      const bullets = [sourceWords(store(), p.source), ...filterLines(store(), parts(), filter())];
      props.insert([`> [!list] ${listWords(headingOf(parts(), filter(), name))}`, ...bullets.map((words) => `> - ${words}`)].join("\n"));
    };
    return (
      <>
        <div class="live-filters">
          <Chip size="md">{from().name}</Chip>
          <FilterRow fields={partFields(parts(), filter, change, true)} unread={unread()} />
        </div>
        {/* What Insert gives. Its rows open and tick once they are in the note. */}
        <div inert><ListRows host={props.host} kind={p.source.kind} source={from()} lines={lines()} /></div>
        <div class="live-actions">
          <Button size="sm" variant="outline" onClick={props.cancel}>Cancel</Button>
          <Button size="sm" onClick={() => submit()} disabled={!!stopped() || !ready()} title={stopped()}>Insert</Button>
        </div>
      </>
    );
  }
  let submit = () => {};
  return (
    <div ref={root} role="group" aria-label="New live list"
      onKeyDown={(e) => {
        // A menu's Escape is its own.
        if (e.key !== "Escape" || e.defaultPrevented || !root.contains(e.target as Node)) return;
        e.preventDefault();
        e.stopPropagation();
        props.cancel();
      }}>
      <TextField value={line()} onChange={setLine}>
        <TextFieldInput ref={field} aria-label="What the list shows" placeholder="open craft fair tasks due this week" autocomplete="off"
          onKeyDown={(e: KeyboardEvent) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); submit(); } }} />
      </TextField>
      <Show when={source()} keyed>{(from) => <Body source={from} />}</Show>
    </div>
  );
}

export function drawComposer(el: HTMLElement, host: ListHost, hooks: ComposerHooks) {
  return render(() => <ListComposer host={host} {...hooks} />, el);
}
