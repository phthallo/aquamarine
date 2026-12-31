import type { SavedView } from "../views/generic/types";

// What every importer reads and what it makes. An importer turns another
// app's export into a preview (notes, projects, tasks...), and the preview
// becomes one change set (plan.ts) that the person accepts all, some or none
// of, and undoes as a whole (apply.ts).

// A file of the export, out of its zip. `path` is NFC, with "/" between
// folders.
// `loose`: chosen as a single file, so the folder it was in isn't known.
export interface SourceFile { path: string; bytes: Uint8Array; loose?: boolean }

// A Markdown link in a note's body to the file `path` of the import, written
// as `before`, the file's name in the workspace, `after`.
export interface FileLink { from: number; to: number; path: string; before: string; after: string }

// A picture a note names that the import doesn't have. `byName`: an
// `![[embed]]`, which a file of that name in the workspace also fills.
export interface MissingPicture { path: string; byName?: boolean }

export type RejectReason = "too-large" | "not-text" | "no-title" | "not-json" | "trashed" | "canceled" | "not-found";

export interface Rejected { path: string; reason: RejectReason }

export interface Source { files: SourceFile[]; rejected: Rejected[] }

export interface PlannedNote {
  // Where it came from, shown on its row and used to sort.
  path: string;
  // Folders above it, top first. A folder named like a note this import makes
  // in the same place is that note, as Obsidian and Notion nest subpages.
  folders: string[];
  title: string;
  body: string;
  // A daily note: it goes in the daily notes folder, before `folders`.
  daily?: boolean;
  template?: boolean;
  icon?: string | null;
  // A canvas: `body` is a JSON Canvas file.
  canvas?: boolean;
  links?: FileLink[];
  missing?: MissingPicture[];
}

export interface PlannedProject { key: string; name: string }

export interface PlannedTask {
  key: string;
  title: string;
  notes?: string;
  due_on?: string;
  snoozed_until?: string;
  done?: boolean;
  tags: string[];
  // A PlannedProject key.
  project?: string;
  // Steps made as its subtasks, each done or not.
  checklist: { title: string; done: boolean }[];
}

export interface PlannedRoutine { key: string; name: string; days: string[]; steps: { name: string; estimated_seconds: number }[] }

// A workflow an extension's manifest declares, set up for the member.
export interface PlannedWorkflow { key: string; extension: string; id: string; name: string }

// A saved view a blueprint adds, as the saved-views store keeps it
// (views/generic/saved.ts), less the id and time it gets when saved.
export type NewView = Omit<SavedView, "id" | "created_at">;

// `detail`: its source and layout, "Tasks, Board".
export interface PlannedView { key: string; view: NewView; detail: string }

export interface ImportPreview {
  // The app it came from, or the blueprint's name.
  source: string;
  notes: PlannedNote[];
  projects: PlannedProject[];
  tasks: PlannedTask[];
  routines: PlannedRoutine[];
  workflows: PlannedWorkflow[];
  views: PlannedView[];
  // A line for each of a blueprint's saved views left out, saying why.
  refused: string[];
  // Files that are not notes, added as attachments before the notes.
  attachments: SourceFile[];
  rejected: Rejected[];
}

export interface Importer {
  id: "obsidian" | "notion" | "logseq" | "keep" | "things";
  name: string;
  // How sure it is that `source` is its export: 0 for not at all.
  detect(source: Source): number;
  preview(source: Source): ImportPreview;
}

export const emptyPreview = (source: string): ImportPreview => ({ source, notes: [], projects: [], tasks: [], routines: [], workflows: [], views: [], refused: [], attachments: [], rejected: [] });
