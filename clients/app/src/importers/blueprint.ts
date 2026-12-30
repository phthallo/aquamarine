// An extension's blueprint (manifest "blueprints", F9) as a preview, so it is
// added and undone as one change set like an import. Template placeholders
// stay as written: they are filled in when a note is made from the template.
import type { Blueprint, Manifest } from "../extensions/manifest";
import type { ExtensionHost } from "../extensions/host";
import { builtIn } from "../extensions/hosts";
import type { Store } from "../store";
import { savedViews } from "../views/generic/saved";
import { plannedViews } from "./blueprint_views";
import { toChangeSet } from "./plan";
import { reviewChangeSet } from "./sheet";
import { emptyPreview, type ImportPreview } from "./types";

// Shows what adding `blueprint` makes as one change set; nothing is written
// until it is accepted. Its workflows are set up as `workflows.ensure`
// sets them up. Undo pauses them: the server deletes an extension's
// workflows only with the extension.
export async function addBlueprint(store: Store, host: ExtensionHost, manifest: Manifest, blueprint: Blueprint) {
  const workflows = blueprint.workflows.length
    ? (await store.api.workflows()).flatMap((w) => (w.extension?.id === manifest.id && w.enabled ? [`${manifest.id}/${w.extension.key}`] : []))
    : [];
  const plan = await toChangeSet(blueprintPreview(manifest, blueprint), { ...(await store.importWorkspace(workflows)), views: savedViews(store) });
  return reviewChangeSet(store, {
    title: blueprint.name,
    plan,
    ensure: async (extension, id) => {
      // One that is part of the app may not be on yet.
      if (builtIn(extension)) await host.ensureOfficial(extension);
      return (await store.api.ensureWorkflow(extension, id, host.scopesOf(extension))).id;
    },
    pauseWorkflow: (id) => store.api.updateWorkflow(id, { enabled: false })
  });
}

export function blueprintPreview(manifest: Pick<Manifest, "id" | "name" | "workflows" | "collections">, blueprint: Blueprint): ImportPreview {
  const preview = emptyPreview(blueprint.name);
  const at = `${manifest.id}/${blueprint.id}`;
  preview.notes = blueprint.notes.map((n, i) => ({
    path: `${at}/notes/${i}`,
    folders: n.folder ? n.folder.split("/").map((s) => s.trim()) : [],
    title: n.title,
    body: n.body,
    ...(n.template && { template: true }),
    ...(n.icon && { icon: n.icon }),
    ...(n.kind === "canvas" && { canvas: true })
  }));
  preview.projects = blueprint.projects.map((name) => ({ key: `project:${name}`, name }));
  preview.tasks = blueprint.tasks.map((t, i) => ({
    key: `task:${i}`,
    title: t.title,
    ...(t.notes && { notes: t.notes }),
    tags: t.tags,
    ...(t.project && { project: `project:${t.project}` }),
    checklist: t.checklist.map((title) => ({ title, done: false }))
  }));
  preview.routines = blueprint.routines.map((r, i) => ({
    key: `routine:${i}`,
    name: r.name,
    days: r.days,
    steps: r.steps.map((s) => ({ name: s.name, estimated_seconds: Math.round(s.minutes * 60) }))
  }));
  preview.workflows = blueprint.workflows.map((id) => ({ key: `workflow:${id}`, extension: manifest.id, id, name: manifest.workflows.find((w) => w.id === id)?.name ?? id }));
  ({ views: preview.views, refused: preview.refused } = plannedViews(manifest, blueprint.views, at));
  return preview;
}
