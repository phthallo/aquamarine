// The meeting notes of a calendar event (calendar.tsx): the note it links and
// the note's open action items.
import { createEffect, createResource, createSignal, For, on, onMount, Show } from "solid-js";
import { FileText, Square, X } from "lucide-solid";
import { Button } from "~/ui/button";
import { EditorRow } from "./shared_fields";
import { actionItems, type ActionItem } from "../action_items";
import { fmtDayLabel, localDay, noteTitle } from "../format";
import { attempt, undoNote } from "../notify";
import { useStore } from "../solid";
import type { Store } from "../store";
import { notesSealed } from "../suggest_setting";
import { coreRef } from "../link_search";
import "../styles/meeting_row.css";

// `pending`: the title of a note that Save makes.
export default function MeetingRow(props: { store: Store; id: string; pending?: string | undefined; onOpen: (ref: string) => void; onRemove?: (() => void) | undefined }) {
  const store = useStore(props.store);
  const page = () => store().pages.get(props.id);
  // The chip that was pressed is gone, so its note takes the focus.
  let link!: HTMLButtonElement;
  onMount(() => { if (props.pending) link.focus(); });
  createEffect(on(() => props.id, (id) => { if (!props.pending) void props.store.loadPage(id).catch(() => {}); }));
  const [sealed] = createResource(() => notesSealed(props.store).catch(() => true));
  // Read again when the note, one of its tasks or the members change.
  const seen = () => JSON.stringify([props.id, page()?.updated_at, page()?.body?.length, store().assignable.length, [...store().tasks.values()].flatMap((t) => (t.page_id === props.id ? [t.id, t.title] : []))]);
  const [read] = createResource(seen, async (): Promise<ActionItem[]> => {
    const note = page();
    return note && !note.locked ? actionItems(props.store, note).catch(() => []) : [];
  });
  const items = () => read.latest ?? [];
  // A task isn't encrypted, so an encrypted note makes none.
  const count = () => (sealed() === false ? items().filter((i) => i.make).length : 0);
  const [busy, setBusy] = createSignal(false);

  async function make() {
    if (busy()) return;
    const { store: s, id } = props;
    setBusy(true);
    await attempt(async () => {
      // What was just written in the note goes first.
      await s.flush();
      let made = await s.api.makeActionItems(id);
      await s.sync();
      const n = made.created.length;
      if (!n) return;
      undoNote(`Made ${n} ${n === 1 ? "task" : "tasks"}`, async () => {
        if (made.undo) await s.api.undoActionItems(id, made.undo);
        await s.sync();
      }, async () => {
        made = await s.api.makeActionItems(id);
        await s.sync();
      });
    });
    setBusy(false);
  }

  const who = (item: ActionItem) => [item.owner, item.due_on && fmtDayLabel(localDay(item.due_on), store().today?.date)].filter(Boolean).join(", ");
  return (
    <EditorRow icon={<FileText />}>
      <div class="meeting-notes">
        <div class="meeting-head">
          <span class="chip">
            <button ref={link} type="button" id="event-meeting" class="meeting-open" onClick={() => props.onOpen(coreRef("note", props.id))}>
              <FileText size={12} aria-hidden="true" /><span class="sr-only">Meeting notes: </span><span>{props.pending ?? noteTitle(page())}</span>
            </button>
            <Show when={props.onRemove}>
              <button type="button" class="chip-remove" aria-label="Remove meeting notes" onClick={() => props.onRemove!()}><X size={12} /></button>
            </Show>
          </span>
          <Show when={count()}>
            <Button variant="link" size="sm" disabled={busy()} onClick={() => void make()}>Make {count()} {count() === 1 ? "task" : "tasks"}</Button>
          </Show>
        </div>
        <Show when={items().length}>
          <ul class="meeting-items" tabIndex={items().length > 8 ? 0 : undefined} aria-label="Action items">
            <For each={items()}>{(item) => (
              <li>
                <Square size={16} aria-hidden="true" />
                <span class="meeting-what">{item.what}</span>
                <Show when={item.task}>{(task) => <button type="button" class="link" aria-label={`Task: ${item.what}`} onClick={() => props.onOpen(coreRef("task", task()))}>Task</button>}</Show>
                <span class="meeting-who">{who(item)}</span>
              </li>
            )}</For>
          </ul>
        </Show>
      </div>
    </EditorRow>
  );
}
