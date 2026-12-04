import { createSignal, For, Show } from "solid-js";
import type { Store } from "../../store";
import type { ImportResult } from "../../types";
import type { ImportOutcome, ImportPlanItem } from "../../vault_import";
import { Button } from "~/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "~/ui/dialog";
import { attempt, note } from "../../notify";
import { Row } from "./row";

// `unread`: files the preview listed as not UTF-8 or without a title,
// which the import passes over without counting.
function summary(result: ImportResult, unread: number) {
  const parts = [];
  const skipped = result.skipped + unread;
  if (result.created) parts.push(`${result.created} ${result.created === 1 ? "page" : "pages"} added`);
  if (result.updated) parts.push(`${result.updated} updated`);
  if (skipped) parts.push(`${skipped} skipped`);
  return parts.length ? `${parts.join(", ")}.` : "No Markdown notes found.";
}

const RESULT: Record<ImportOutcome, string> = {
  create: "New note",
  overwrite: "Replaces the note's text",
  unchanged: "Unchanged",
  "too-large": "Skipped: over 2 MB",
  "not-text": "Skipped: not UTF-8 text",
  "no-title": "Skipped: no title",
  replaced: "Skipped: a later file has this name"
};

// "3 new notes, 1 overwritten, 2 unchanged, 1 skipped."
function planSummary(items: ImportPlanItem[]) {
  const count = (outcome: ImportOutcome) => items.filter((i) => i.outcome === outcome).length;
  const [created, overwritten, unchanged] = [count("create"), count("overwrite"), count("unchanged")];
  const skipped = items.length - created - overwritten - unchanged;
  const parts = [
    created ? `${created} new ${created === 1 ? "note" : "notes"}` : "",
    overwritten ? `${overwritten} overwritten` : "",
    unchanged ? `${unchanged} unchanged` : "",
    skipped ? `${skipped} skipped` : ""
  ].filter(Boolean);
  return `${parts.join(", ")}.`;
}

export function Import(props: { store: Store }) {
  const [busy, setBusy] = createSignal<"" | "Reading" | "Importing">("");
  const [plan, setPlan] = createSignal<{ files: File[]; items: ImportPlanItem[] } | null>(null);
  let input!: HTMLInputElement;
  const overwrites = () => plan()?.items.filter((i) => i.outcome === "overwrite").length ?? 0;
  const writes = () => plan()?.items.some((i) => i.outcome === "create" || i.outcome === "overwrite") ?? false;

  async function chosen() {
    const files = [...(input.files || [])];
    input.value = "";
    if (!files.length) return;
    setBusy("Reading");
    await attempt(async () => {
      const items = await props.store.previewImport(files);
      if (items.length) setPlan({ files, items });
      else note("No Markdown notes found.");
    });
    setBusy("");
  }

  async function apply() {
    const files = plan()?.files;
    if (!files) return;
    const unread = plan()!.items.filter((i) => i.outcome === "not-text" || i.outcome === "no-title").length;
    setBusy("Importing");
    await attempt(async () => {
      note(summary(await props.store.importNotes(files), unread));
    });
    setPlan(null);
    setBusy("");
  }

  return (
    <Row label="Markdown zip or files" hint="Folders become subpages and a note with the same name as a page updates it.">
      <input ref={input} type="file" accept=".zip,.md,application/zip,text/markdown" multiple hidden onChange={chosen} />
      <Button size="sm" variant="outline" disabled={!!busy()} onClick={() => input.click()}>{busy() || "Choose files"}</Button>
      <Dialog open={!!plan()} onOpenChange={(open) => { if (!open && busy() !== "Importing") setPlan(null); }}>
        <DialogContent class="import-plan max-w-[640px]">
          <DialogTitle>Import notes</DialogTitle>
          <DialogDescription>{planSummary(plan()?.items ?? [])}</DialogDescription>
          <Show when={overwrites()}>
            <p class="import-warning">{overwrites() === 1 ? "1 note will have its text replaced." : `${overwrites()} notes will have their text replaced.`}</p>
          </Show>
          <table class="import-plan-table">
            <thead><tr><th>File</th><th>Result</th></tr></thead>
            <tbody>
              <For each={plan()?.items ?? []}>{(item) => <tr><td>{item.path}</td><td>{RESULT[item.outcome]}</td></tr>}</For>
            </tbody>
          </table>
          <div class="form-actions">
            <Button disabled={!writes() || !!busy()} onClick={apply}>{busy() === "Importing" ? "Importing" : "Import"}</Button>
            <Button variant="outline" disabled={!!busy()} onClick={() => setPlan(null)}>Cancel</Button>
          </div>
        </DialogContent>
      </Dialog>
    </Row>
  );
}
