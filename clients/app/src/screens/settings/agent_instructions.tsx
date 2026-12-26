import { createEffect, createMemo, createSignal, For, onMount, Show } from "solid-js";
import { AGENT_NOTE } from "../../agent_note";
import { noteTitle } from "../../format";
import { notice, undoNote } from "../../notify";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import { notesSealed } from "../../suggest_setting";
import type { Page } from "../../types";
import { Button } from "~/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { Row } from "./row";

const NAME = "Agent instructions";
// `LIMIT` in crates/aquamarine-server/src/routes/agent_note.rs.
const LIMIT = 4000;

// The note whose text goes to the member's outside agents.
export function AgentInstructions(props: { store: Store }) {
  const store = useStore(props.store);
  const id = () => String(store().preferences[AGENT_NOTE] ?? "");
  const note = () => store().pages.get(id());
  const [sealed, setSealed] = createSignal(false);
  // The chosen note that the server no longer has.
  const [gone, setGone] = createSignal("");
  onMount(() => { void notesSealed(props.store).then(setSealed, () => {}); });
  // Read again also when this device has it: only the server knows whether
  // its text is the approved one.
  let read = "";
  createEffect(() => {
    const wanted = id();
    if (!wanted || note()?.locked || gone() === wanted || (read === wanted && note()?.body != null)) return;
    read = wanted;
    props.store.loadPage(wanted).catch((e: { status?: number }) => { if (e.status === 404) setGone(wanted); });
  });

  const hint = () => {
    if (sealed() || note()?.locked) return "Encrypted notes are not sent";
    if (!id()) return null;
    if (gone() === id()) return "Deleted";
    if (note()?.archived_at) return "Archived, not sent";
    if (note()?.agent_instructions_changed) return "Changed by someone else, not sent";
    const body = note()?.body?.trim();
    if (body === "") return "Empty";
    const count = body ? [...body].length : 0;
    return count > LIMIT ? `${count.toLocaleString("en")} of ${LIMIT.toLocaleString("en")} characters` : null;
  };

  // The server's copy says whether the text is now the approved one.
  const save = async (next: string) => {
    await props.store.updatePreferences({ [AGENT_NOTE]: next });
    await props.store.flush();
    if (next) await props.store.loadPage(next);
  };
  const keep = (next: string) => void save(next).catch(() => {});
  function pick(next: string) {
    const before = id();
    keep(next);
    const text = next ? `Agents follow “${noteTitle(props.store.pages.get(next) ?? { title: "" })}”` : "Removed agent instructions";
    if (next === before) notice({ text });
    else undoNote(text, () => keep(before), () => keep(next));
  }
  // The id is made here, so the one kept is the note's for good.
  const make = () => pick(props.store.createPage(NAME, "", null, "page", crypto.randomUUID()).id);
  const notes = createMemo(() => [...(store().pageList as Page[])].sort((a, b) => noteTitle(a).localeCompare(noteTitle(b))));
  let choose: HTMLButtonElement | undefined;
  return (
    <Row label={NAME} hint={hint()}>
      <div class="row agent-note">
        <Show when={note()}>{(page) => <Button size="sm" variant="link" onClick={() => { location.hash = `#/page/${id()}`; }}>{noteTitle(page())}</Button>}</Show>
        <Show when={id() || !sealed()}>
          <DropdownMenu>
            <DropdownMenuTrigger as={Button} ref={(el: HTMLButtonElement) => { choose = el; }} size="sm" variant="outline">{id() ? "Change" : "Choose note"}</DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onSelect={make}>New</DropdownMenuItem>
              <DropdownMenuSeparator />
              <For each={notes()}>{(p) => <DropdownMenuItem onSelect={() => pick(p.id)}>{noteTitle(p)}</DropdownMenuItem>}</For>
            </DropdownMenuContent>
          </DropdownMenu>
        </Show>
        <Show when={id()}><Button size="sm" variant="outline" onClick={() => { choose?.focus(); pick(""); }}>Remove</Button></Show>
      </div>
    </Row>
  );
}
