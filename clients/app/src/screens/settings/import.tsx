import { createSignal } from "solid-js";
import type { Store } from "../../store";
import { Button } from "~/ui/button";
import { attempt, notice } from "../../notify";
import { Row } from "./row";

// Reads the chosen export on this device and shows what importing it adds
// as one change set (importers/). Nothing is written until it is accepted.
export function Import(props: { store: Store }) {
  const [busy, setBusy] = createSignal(false);
  let input!: HTMLInputElement;

  async function run(files: File[]) {
    setBusy(true);
    await attempt(async () => {
      const { previewFiles, toChangeSet, reviewChangeSet } = await import("../../importers/ui");
      const preview = await previewFiles(files);
      if (!preview) { notice({ text: "No notes or tasks found in those files." }); return; }
      const plan = await toChangeSet(preview, await props.store.importWorkspace());
      setBusy(false);
      await reviewChangeSet(props.store, { title: `Import from ${preview.source}`, plan, again: () => void run(files) });
    });
    setBusy(false);
  }

  function chosen() {
    const files = [...(input.files || [])];
    input.value = "";
    if (files.length) void run(files);
  }

  return (
    <Row label="Import" hint="Obsidian, Notion, Logseq, Google Keep or Things.">
      <input ref={input} type="file" accept=".zip,.md,.json,.txt,application/zip,text/markdown,application/json,image/*" multiple hidden onChange={chosen} />
      <Button size="sm" variant="outline" disabled={busy()} onClick={() => input.click()}>{busy() ? "Reading" : "Choose files"}</Button>
    </Row>
  );
}
