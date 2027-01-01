import { createResource, createSignal } from "solid-js";
import type { Store } from "../../store";
import { Button } from "~/ui/button";
import { attempt, notice } from "../../notify";
import { notesSealed } from "../../suggest_setting";
import { Row } from "./row";

// The sample content that fits what the workspace was set up for. The server
// adds it once while its note is there.
export function SampleContent(props: { store: Store }) {
  const [busy, setBusy] = createSignal(false);
  const [sealed] = createResource(() => notesSealed(props.store));
  async function add() {
    setBusy(true);
    if (await attempt(async () => { await props.store.api.updateOnboarding("sample", {}); await props.store.refresh(); })) notice({ text: "Sample tasks and notes added" });
    setBusy(false);
  }
  return (
    <Row label="Sample tasks and notes" hint={sealed() ? "Off because your notes are encrypted." : null}>
      <Button size="sm" variant="outline" aria-label="Add sample tasks and notes" disabled={busy() || sealed()} onClick={add}>{busy() ? "Adding" : "Add"}</Button>
    </Row>
  );
}
