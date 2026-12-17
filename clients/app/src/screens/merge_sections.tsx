import { For, Show, createMemo, onMount } from "solid-js";
import { Button } from "../ui/button";
import { diffText, type Part } from "../text_diff";
import type { Tidied } from "../note_log";
import "../styles/merge_sections.css";

export type MergeItem = Part | { note: string };

const KEPT_BOTH = "Kept beside another line for the same day. Delete one if they say the same thing.";

// The diff from `before` to the merged note, with a note under each moved
// line that was kept beside a different line for the same day. Such a line
// the diff shows only as changed words has its note in `unplaced`.
export function mergeItems(before: string, tidied: Tidied): { items: MergeItem[]; unplaced: string[] } {
  const wanted = new Set(tidied.kept_both.map((l) => l.trimEnd()));
  const placed = new Set<string>();
  const items: MergeItem[] = [];
  for (const part of diffText(before, tidied.body)) {
    if (part.op !== "ins") {
      items.push(part);
      continue;
    }
    let run = "";
    for (const line of part.text.split(/(?<=\n)/)) {
      const bare = line.trimEnd();
      if (wanted.has(bare) && !placed.has(bare)) {
        placed.add(bare);
        // The note is a block, so it ends the line in place of its break.
        items.push({ ...part, text: run + line.replace(/\r?\n$/, "") }, { note: KEPT_BOTH });
        run = "";
      } else run += line;
    }
    if (run) items.push({ ...part, text: run });
  }
  return { items, unplaced: [...wanted].filter((l) => !placed.has(l)) };
}

const Note = (props: { text: string }) => <p class="merge-note"><span class="merge-dot" aria-hidden="true" />{props.text}</p>;

// "Merge repeated sections" shown in place of the note's text: the note as
// it would read, removed blocks struck and added ones marked, with Cancel
// and Merge in a bar at the top, or at the bottom on a phone. `render` turns
// Markdown into the note's HTML; without it (source mode) the text is shown
// as typed.
export function MergePreview(props: { before: string; tidied: Tidied; bottom: boolean; render?: ((markdown: string) => string) | undefined; onCancel: () => void; onMerge: () => void }) {
  const shown = createMemo(() => mergeItems(props.before, props.tidied));
  const summary = () => (props.tidied.merged === 1 ? "1 repeated section moves into its first copy" : `${props.tidied.merged} repeated sections move into their first copies`);
  let merge: HTMLButtonElement | undefined;
  onMount(() => merge?.focus({ preventScroll: true }));
  const bar = () => (
    <div class="merge-bar" classList={{ bottom: props.bottom }} role="group" aria-label="Merge repeated sections">
      <span class="merge-summary"><b>Merge repeated sections</b> {summary()}</span>
      <span class="merge-actions">
        <Button variant="outline" size="sm" onClick={() => props.onCancel()}>Cancel</Button>
        <Button size="sm" ref={merge} onClick={() => props.onMerge()}>Merge</Button>
      </span>
    </div>
  );
  const block = (item: MergeItem) => {
    if ("note" in item) return <Note text={item.note} />;
    const html = props.render!(item.text);
    return item.op === "del" ? <del class="merge-block" innerHTML={html} /> : item.op === "ins" ? <ins class="merge-block" innerHTML={html} /> : <div class="merge-block" innerHTML={html} />;
  };
  return (
    <div class="merge-preview" onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); props.onCancel(); } }}>
      <Show when={!props.bottom}>{bar()}</Show>
      <For each={shown().unplaced}>{(line) => <Note text={`“${line.replace(/^[-*+]\s+/, "")}”: ${KEPT_BOTH}`} />}</For>
      <For each={props.tidied.left}>{(heading) => <Note text={`“${heading}” is repeated but has sub-headings, so it stays where it is.`} />}</For>
      <Show
        when={props.render}
        fallback={
          <div class="ai-diff merge-source" aria-label="The note after merging">
            <For each={shown().items}>{(item) => "note" in item
              ? <span class="merge-note"><span class="merge-dot" aria-hidden="true" />{item.note}</span>
              : item.op === "eq" ? item.text : item.op === "del" ? <del>{item.text}</del> : <ins>{item.text}</ins>}</For>
          </div>
        }
      >
        {/* A preview: its links do not open anything. */}
        <div class="prose merge-diff" aria-label="The note after merging" onClick={(e) => { if ((e.target as Element).closest("a")) e.preventDefault(); }}>
          <For each={shown().items}>{block}</For>
        </div>
      </Show>
      <Show when={props.bottom}>{bar()}</Show>
    </div>
  );
}
