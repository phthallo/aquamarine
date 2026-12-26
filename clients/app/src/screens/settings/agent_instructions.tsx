import { createEffect, createSignal, onMount, Show } from "solid-js";
import { AGENT_NOTE } from "../../agent_note";
import { noteTitle } from "../../format";
import { undoNote } from "../../notify";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import { notesSealed } from "../../suggest_setting";
import { Button } from "~/ui/button";
import { NEW_PAGE, PageLinkField } from "../shared_fields";
import { Row } from "./row";

const NAME = "Agent instructions";
// `LIMIT` in crates/aquamarine-server/src/routes/agent_note.rs.
const LIMIT = 4000;

// The note whose text goes to the member's outside agents.
export function AgentInstructions(props: { store: Store }) {
  const store = useStore(props.store);
  const id = () => String(store().preferences[AGENT_NOTE] ?? "");
  const note = () => store().pages.get(id());
  const [picking, setPicking] = createSignal(false);
  const [sealed, setSealed] = createSignal(false);
  // The chosen note that the server no longer has.
  const [gone, setGone] = createSignal("");
  let controls: HTMLDivElement | undefined;
  onMount(() => { void notesSealed(props.store).then(setSealed, () => {}); });
  createEffect(() => {
    const wanted = id();
    if (!wanted || note()?.body != null || note()?.locked || gone() === wanted) return;
    props.store.loadPage(wanted).catch((e: { status?: number }) => { if (e.status === 404) setGone(wanted); });
  });

  const hint = () => {
    if (sealed() || note()?.locked) return "Encrypted notes are not sent";
    if (!id()) return null;
    if (gone() === id()) return "Deleted";
    if (note()?.archived_at) return "Archived, not sent";
    const body = note()?.body?.trim();
    if (body === "") return "Empty";
    const count = body ? [...body].length : 0;
    return count > LIMIT ? `${count.toLocaleString("en")} of ${LIMIT.toLocaleString("en")} characters` : null;
  };

  const save = (next: string) => void props.store.updatePreferences({ [AGENT_NOTE]: next });
  function pick(value: string) {
    const before = id();
    // The id is made here, so the one kept is the note's for good.
    const next = value === NEW_PAGE ? props.store.createPage(NAME, "", null, "page", crypto.randomUUID()).id : value;
    close();
    if (next === before) return;
    save(next);
    undoNote(next ? `Agents get ${noteTitle(props.store.pages.get(next) ?? { title: "" })}` : "Removed agent instructions", () => save(before), () => save(next));
  }
  // The control that had the keyboard goes, so the row's first takes it.
  function close() {
    setPicking(false);
    controls?.querySelector("button")?.focus();
  }
  return (
    <Row label={NAME} hint={hint()} for={picking() ? "agent-note" : undefined}>
      <div class="row agent-note" ref={(el) => { controls = el; }} onKeyDown={(e) => { if (picking() && e.key === "Escape") { e.stopPropagation(); close(); } }}>
        <Show when={!picking()} fallback={<PageLinkField store={props.store} id="agent-note" value="" newTitle={() => NAME} onChange={pick} />}>
          <Show when={id()} fallback={<Show when={!sealed()}><Button size="sm" variant="outline" onClick={() => setPicking(true)}>Choose note</Button></Show>}>
            <Show when={note()}>{(page) => <Button size="sm" variant="link" onClick={() => { location.hash = `#/page/${id()}`; }}>{noteTitle(page())}</Button>}</Show>
            <Button size="sm" variant="outline" onClick={() => setPicking(true)}>Change</Button>
            <Button size="sm" variant="outline" onClick={() => pick("")}>Remove</Button>
          </Show>
        </Show>
      </div>
    </Row>
  );
}
