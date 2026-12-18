import { applyPlan, previewFiles, toChangeSet } from "../src/importers";
import type { Store } from "../src/store";

// An import with every row of its change set accepted, as pressing "Add all"
// in the Data tab's dialog does. Null when no importer reads the files.
export async function importAll(store: Store, files: File[]) {
  const preview = await previewFiles(files);
  if (!preview) return null;
  const plan = await toChangeSet(preview, await store.importWorkspace());
  const done = await applyPlan(store, plan, plan.rows.map((r) => r.id));
  return { created: done.notes.length, skipped: plan.rejected.length, ...(done.files.added ? { files: done.files.added } : {}) };
}
