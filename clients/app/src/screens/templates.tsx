import { For, Show } from "solid-js";
import { FileText } from "lucide-solid";
import { Dialog, DialogContent, DialogDescription, DialogTitle, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { attempt } from "../notify";

// The templates to start a note from; resolves the picked one's id.
export function pickTemplate(store: Store): Promise<string | null> {
  return openDialog<string | null>((close) => (
    <Dialog open onOpenChange={(next) => { if (!next) close(null); }}>
      <DialogContent class="template-picker">
        <DialogTitle>New note from template</DialogTitle>
        <Show when={store.templates.length} fallback={
          <EmptyState title="No templates yet">Open a note and choose "Use as template" in its … menu.</EmptyState>
        }>
          <DialogDescription>{"{{date}}"} and {"{{title}}"} in a template are filled in.</DialogDescription>
          <ul class="template-list">
            <For each={store.templates}>{(t) => (
              <li>
                <button type="button" onClick={() => close(t.id)}>
                  <Show when={t.icon} fallback={<FileText size={14} aria-hidden="true" />}><span aria-hidden="true">{t.icon}</span></Show>
                  {t.title || "Untitled"}
                </button>
              </li>
            )}</For>
          </ul>
        </Show>
        <div class="form-actions">
          <Button variant="outline" onClick={() => close(null)}>Cancel</Button>
        </div>
      </DialogContent>
    </Dialog>
  ));
}

// Asks for a template and opens a new note made from it.
export async function newFromTemplate(store: Store, nav: Pick<Nav, "page">) {
  const id = await pickTemplate(store);
  if (!id) return;
  await attempt(async () => nav.page((await store.duplicatePage(id)).id));
}

// Marks a note as a template, or stops using it as one.
export function setTemplate(store: Store, id: string, on: boolean) {
  return attempt(() => store.updatePage(id, { template: on }));
}
