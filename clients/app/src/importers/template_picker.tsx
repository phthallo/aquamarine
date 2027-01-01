import { For, Show, createSignal } from "solid-js";
import { FileText, LayoutTemplate } from "lucide-solid";
import { Dialog, DialogContent, DialogDescription, DialogTitle, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import type { Store } from "../store";
import type { Nav } from "../screens/shell";
import { attempt } from "../notify";
import meetings from "../../../../community/meetings/manifest.json";
import { validateManifest, type Blueprint, type Manifest } from "../extensions/manifest";
import { hostFor } from "../extensions/hosts";
import { addBlueprint } from "./blueprint";
import { devTemplates, type DevTemplate } from "./dev_templates";
import "./importers.css";

// The picker of "New note from template" (screens/templates.tsx loads it).

type Offer = { manifest: Manifest; blueprint: Blueprint };
type Picked = { template: string } | { made: DevTemplate } | Offer | null;

// The first template note of a blueprint once it is in the workspace.
const added = (store: Store, b: Blueprint) => {
  const title = b.notes.find((n) => n.template)?.title.toLowerCase();
  return store.templates.find((t) => t.title?.toLowerCase() === title);
};

// The templates to start a note from, then the templates enabled extensions
// offer (blueprints with a template note) that are not added yet, then the
// Dev agents', which show once the member's agents are read.
export async function pickTemplate(store: Store): Promise<Picked> {
  const enabled = (hostFor(store)?.states() ?? []).filter((s) => s.enabled).map((s) => s.manifest);
  // Meetings is part of the app, so its template is offered before it is on.
  // Adding it registers its workflow, which only a manager may do.
  if (hostFor(store) && store.manager && !enabled.some((m) => m.id === meetings.id)) enabled.push(validateManifest(meetings));
  const offered = enabled.flatMap((manifest) => {
    const blueprints = (manifest.blueprints ?? []).filter((b) => b.notes.some((n) => n.template) && !added(store, b));
    return blueprints.length ? [{ manifest, blueprints }] : [];
  });
  const [dev, setDev] = createSignal<DevTemplate[]>();
  void devTemplates(store).then(setDev);
  return openDialog<Picked>((close) => (
    <Dialog open onOpenChange={(next) => { if (!next) close(null); }}>
      <DialogContent class="template-picker">
        <DialogTitle>New note from template</DialogTitle>
        <Show when={store.templates.length || offered.length || dev()?.length} fallback={
          <Show when={dev()}><EmptyState size="line" title={'No templates yet. Open a note and choose "Use as template" in its … menu.'} /></Show>
        }>
          <DialogDescription>{"{{date}}"} and {"{{title}}"} in a template are filled in.</DialogDescription>
          <Show when={store.templates.length}>
            <ul class="template-list">
              <For each={store.templates}>{(t) => (
                <li>
                  <button type="button" onClick={() => close({ template: t.id })}>
                    <Show when={t.icon} fallback={<FileText size={16} aria-hidden="true" />}><span aria-hidden="true">{t.icon}</span></Show>
                    {t.title || "Untitled"}
                  </button>
                </li>
              )}</For>
            </ul>
          </Show>
          <For each={offered}>{(group) => (
            <section class="template-group">
              <h3 class="group-label">{group.manifest.name}</h3>
              <ul class="template-list">
                <For each={group.blueprints}>{(blueprint) => (
                  <li>
                    <button type="button" onClick={() => close({ manifest: group.manifest, blueprint })}>
                      <LayoutTemplate size={16} aria-hidden="true" />
                      {blueprint.name}
                    </button>
                  </li>
                )}</For>
              </ul>
            </section>
          )}</For>
          <Show when={dev()?.length}>
            <section class="template-group">
              <h3 class="group-label">Dev</h3>
              <ul class="template-list">
                <For each={dev()}>{(made) => (
                  <li>
                    <button type="button" onClick={() => close({ made })}>
                      <LayoutTemplate size={16} aria-hidden="true" />
                      {made.title}
                    </button>
                  </li>
                )}</For>
              </ul>
            </section>
          </Show>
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
  if ("made" in picked) return void nav.page(store.createPage(picked.made.title, picked.made.body).id);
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
