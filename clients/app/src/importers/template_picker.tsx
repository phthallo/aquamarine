import { For, Show } from "solid-js";
import { FileText, LayoutTemplate } from "lucide-solid";
import { Dialog, DialogContent, DialogDescription, DialogTitle, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import type { Store } from "../store";
import type { Nav } from "../screens/shell";
import { attempt } from "../notify";
import type { Blueprint, Manifest } from "../extensions/manifest";
import { hostFor } from "../extensions/hosts";
import { addBlueprint } from "./blueprint";
import "./importers.css";

// The picker of "New note from template" (screens/templates.tsx loads it).

type Offer = { manifest: Manifest; blueprint: Blueprint };
type Picked = { template: string } | Offer | null;

// The first template note of a blueprint once it is in the workspace.
const added = (store: Store, b: Blueprint) => {
  const title = b.notes.find((n) => n.template)?.title.toLowerCase();
  return store.templates.find((t) => t.title?.toLowerCase() === title);
};

// The templates to start a note from, then the templates enabled extensions
// offer (blueprints with a template note) that are not added yet.
export async function pickTemplate(store: Store): Promise<Picked> {
  const offered = (hostFor(store)?.states() ?? []).flatMap((s) => {
    const blueprints = s.enabled ? (s.manifest.blueprints ?? []).filter((b) => b.notes.some((n) => n.template) && !added(store, b)) : [];
    return blueprints.length ? [{ manifest: s.manifest, blueprints }] : [];
  });
  return openDialog<Picked>((close) => (
    <Dialog open onOpenChange={(next) => { if (!next) close(null); }}>
      <DialogContent class="template-picker">
        <DialogTitle>New note from template</DialogTitle>
        <Show when={store.templates.length || offered.length} fallback={
          <EmptyState title="No templates yet">Open a note and choose "Use as template" in its … menu.</EmptyState>
        }>
          <DialogDescription>{"{{date}}"} and {"{{title}}"} in a template are filled in.</DialogDescription>
          <Show when={store.templates.length}>
            <ul class="template-list">
              <For each={store.templates}>{(t) => (
                <li>
                  <button type="button" onClick={() => close({ template: t.id })}>
                    <Show when={t.icon} fallback={<FileText size={14} aria-hidden="true" />}><span aria-hidden="true">{t.icon}</span></Show>
                    {t.title || "Untitled"}
                  </button>
                </li>
              )}</For>
            </ul>
          </Show>
          <For each={offered}>{(group) => (
            <section class="template-group">
              <h3>{group.manifest.name}</h3>
              <ul class="template-list">
                <For each={group.blueprints}>{(blueprint) => (
                  <li>
                    <button type="button" onClick={() => close({ manifest: group.manifest, blueprint })}>
                      <LayoutTemplate size={14} aria-hidden="true" />
                      {blueprint.name}
                    </button>
                  </li>
                )}</For>
              </ul>
            </section>
          )}</For>
        </Show>
        <div class="form-actions">
          <Button variant="outline" onClick={() => close(null)}>Cancel</Button>
        </div>
      </DialogContent>
    </Dialog>
  ));
}

// Asks for a template and opens a new note made from it. An extension's
// template is added first, with what comes with it, as one change set.
export async function newFromTemplate(store: Store, nav: Pick<Nav, "page">) {
  const picked = await pickTemplate(store);
  if (!picked) return;
  await attempt(async () => {
    let id = "template" in picked ? picked.template : null;
    if (!("template" in picked)) {
      const host = hostFor(store);
      if (!host) return;
      if (!(await addBlueprint(store, host, picked.manifest, picked.blueprint))) return;
      id = added(store, picked.blueprint)?.id ?? null;
    }
    if (id) nav.page((await store.duplicatePage(id)).id);
  });
}
