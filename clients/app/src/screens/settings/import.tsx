import { createSignal } from "solid-js";
import type { Store } from "../../store";
import type { ImportResult } from "../../types";
import { Button } from "~/ui/button";
import { attempt, note } from "../../notify";
import { Row } from "./row";

function summary(result: ImportResult) {
  const parts = [];
  if (result.created) parts.push(`${result.created} ${result.created === 1 ? "page" : "pages"} added`);
  if (result.updated) parts.push(`${result.updated} updated`);
  if (result.skipped) parts.push(`${result.skipped} skipped as too large`);
  return parts.length ? `${parts.join(", ")}.` : "No Markdown notes found.";
}

export function Import(props: { store: Store }) {
  const [busy, setBusy] = createSignal(false);
  let input!: HTMLInputElement;
  async function chosen() {
    const files = [...(input.files || [])];
    input.value = "";
    if (!files.length) return;
    setBusy(true);
    await attempt(async () => {
      const result = await props.store.api.importNotes(files);
      note(summary(result));
      if (result.created || result.updated) await props.store.refresh();
    });
    setBusy(false);
  }
  return (
    <Row label="Vault zip or Markdown files" hint="Folders become subpages and a note with the same name as a page updates it.">
      <input ref={input} type="file" accept=".zip,.md,application/zip,text/markdown" multiple hidden onChange={chosen} />
      <Button size="sm" variant="outline" disabled={busy()} onClick={() => input.click()}>{busy() ? "Importing" : "Choose files"}</Button>
    </Row>
  );
}
