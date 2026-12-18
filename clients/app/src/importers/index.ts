// The importers and the writes of a change set, without UI. Screens load
// ui.ts, which adds the dialogs, and only ui.ts, so the importers are one
// chunk outside the startup bundle.
import { keep } from "./keep";
import { logseq } from "./logseq";
import { notion } from "./notion";
import { obsidian } from "./obsidian";
import { readSource } from "./source";
import { things } from "./things";
import type { Importer, ImportPreview } from "./types";

export const IMPORTERS: readonly Importer[] = [things, keep, logseq, notion, obsidian];

// The importer surest the files are its export, or null when none reads them.
export function detect(source: Parameters<Importer["detect"]>[0]): Importer | null {
  let best: Importer | null = null;
  let score = 0;
  for (const importer of IMPORTERS) {
    const s = importer.detect(source);
    if (s > score) { best = importer; score = s; }
  }
  return best;
}

// The chosen files read by the importer they belong to. Null when no
// importer knows them.
export async function previewFiles(files: File[]): Promise<ImportPreview | null> {
  const source = await readSource(files);
  return detect(source)?.preview(source) ?? null;
}

export { toChangeSet } from "./plan";
export { applyPlan, undoApplied } from "./apply";
export { batches, ImportStopped, typeFor } from "../vault_import";
