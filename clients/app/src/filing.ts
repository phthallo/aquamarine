// Filing a capture entry besides the daily note: a new note in a folder, a
// block at the end of a note, a task's project or a recipe. The device does
// every write, so in an encrypted workspace they are sealed as any other.
import { isLocal, type Store } from "./store";
import { isNote } from "./page_kind";
import type { AiBlock, Page } from "./types";
import { withoutJournalEntry } from "./journal";
import { calibrate } from "./suggest_policy";
import { suggestionCounts } from "./suggest_setting";
import { hostFor } from "./extensions/hosts";
import { openTwin } from "./task_twin";

export type FilingBlock = Extract<AiBlock, { type: "filing" }>;

// Below this, after the person's own counts, a filing is shown as a guess.
const GUESS_BELOW = 0.6;
// The server keeps this many destinations and cuts each title to this.
const DESTINATIONS_MAX = 500;
const TITLE_MAX = 200;
const RECIPES = "recipes";
const RECIPES_FOLDER = "Recipes";
const DAILY_TITLE = /^\d{4}-\d{2}-\d{2}$/;
const URL_IN_TEXT = /https?:\/\/[^\s<>()[\]]+/;

export interface Filed {
  kind: FilingBlock["kind"];
  entry: FiledEntry;
  // The AI's title for the filed copy.
  title: string;
  guess: boolean;
  // The note made or added to.
  pageId: string | null;
  // The block added to the end of `pageId`, for "append".
  appended: string | null;
  // The task given the project, whether it was made for this, and the
  // project it had before.
  task: { id: string; made: boolean; before: string | null } | null;
  // The recipe made in the Recipes extension.
  recipe: string | null;
}

// The journal entry a filing is about, in the daily note `dailyId`.
export interface FiledEntry { dailyId: string; dailyTitle: string; anchor: string; text: string; tasks: string[] }

export function isGuess(store: Store, block: FilingBlock) {
  return calibrate(block.confidence, suggestionCounts(store).file) < GUESS_BELOW;
}

// Where an entry can go, for a run in a workspace whose notes the server
// cannot read: folders and sections first, then the most recently changed
// notes. Daily notes, templates and pages not yet on the server are left out.
export function destinations(store: Store) {
  const live = [...store.pages.values()].filter((p) => !p.archived_at && !p.template && p.title?.trim() && !isLocal(store.serverId(p.id)));
  const folders = live.filter((p) => !isNote(p));
  const notes = live.filter((p) => isNote(p) && !DAILY_TITLE.test(p.title.trim()))
    .sort((a, b) => (b.edited_at ?? b.updated_at ?? "").localeCompare(a.edited_at ?? a.updated_at ?? ""));
  return [...folders, ...notes].slice(0, DESTINATIONS_MAX).map((p) => ({
    id: store.serverId(p.id),
    title: p.title.trim().slice(0, TITLE_MAX),
    parent_id: p.parent_id ? store.serverId(p.parent_id) : null
  }));
}

// The entry's words with a link back to it in the daily note.
function copyOf(entry: FiledEntry) {
  return `${entry.text}\n\n[[${entry.dailyTitle}#${entry.anchor}]]`;
}

async function bodyOf(store: Store, id: string) {
  const known = store.pages.get(id);
  if (known?.body != null) return known.body;
  return (await store.loadPage(id)).body ?? null;
}

export const pageOf = (store: Store, id: string | null) => (id ? store.pages.get(id) ?? [...store.pages.values()].find((p) => store.serverId(p.id) === id) : undefined);

function recipesFolder(store: Store): Page | undefined {
  return [...store.pages.values()].find((p) => p.kind === "folder" && !p.parent_id && !p.archived_at && p.title.trim().toLowerCase() === RECIPES_FOLDER.toLowerCase());
}

// Files the entry as the block says. Null when there is nowhere to put it.
export async function fileEntry(store: Store, block: FilingBlock, entry: FiledEntry): Promise<Filed | null> {
  const filed: Filed = { kind: block.kind, entry, title: block.title, guess: isGuess(store, block), pageId: null, appended: null, task: null, recipe: null };
  switch (block.kind) {
    case "note": {
      const parent = block.destination_id ? pageOf(store, block.destination_id)?.id ?? block.destination_id : null;
      return fileAsNote(store, entry, block.title, parent, filed.guess);
    }
    case "append": {
      const page = pageOf(store, block.destination_id);
      if (!page) return null;
      const body = await bodyOf(store, page.id);
      if (body == null) return null;
      const appended = copyOf(entry);
      const kept = body.trimEnd();
      await store.updatePage(page.id, { body: `${kept ? `${kept}\n\n` : ""}${appended}\n` });
      return { ...filed, pageId: page.id, appended };
    }
    case "project": {
      const project = block.destination_id;
      if (!project || !store.projects.has(project)) return null;
      // An open task of the same title is the one the entry means.
      const known = entry.tasks.map((id) => store.tasks.get(id)).find((t) => t) ?? openTwin(store, block.title);
      if (known) {
        if (known.project_id === project) return null;
        const before = known.project_id ?? null;
        await store.updateTask(known.id, { project_id: project });
        return { ...filed, task: { id: known.id, made: false, before } };
      }
      const made = await store.createTask({ title: block.title, project_id: project, page_id: entry.dailyId, source_anchor: entry.anchor });
      return { ...filed, task: { id: made.id, made: true, before: null } };
    }
    case "recipe": {
      const url = entry.text.match(URL_IN_TEXT)?.[0];
      const host = hostFor(store);
      if (url && host?.running.has(RECIPES)) {
        const id = await host.createRecord(RECIPES, RECIPES, { name: block.title, steps: [], source_url: url });
        if (id) return { ...filed, recipe: id };
      }
      const folder = recipesFolder(store);
      return folder ? { ...fileAsNote(store, entry, block.title, folder.id, filed.guess), kind: "recipe" } : null;
    }
  }
}

// A new note for the entry in folder `parentId`, or at the top level.
export function fileAsNote(store: Store, entry: FiledEntry, title: string, parentId: string | null, guess = false): Filed {
  return { kind: "note", entry, title, guess, pageId: store.createPage(title, `${copyOf(entry)}\n`, parentId).id, appended: null, task: null, recipe: null };
}

// Takes a filing back. Answers false, changing nothing, when the block
// added to a note was edited since.
export async function unfile(store: Store, filed: Filed): Promise<boolean> {
  if (filed.task) {
    const id = filed.task.id;
    if (filed.task.made) {
      // A create still being sent would otherwise be saved on the server anyway.
      if (isLocal(store.serverId(id))) await store.flush();
      await store.deleteTask(store.serverId(id));
    } else {
      await store.updateTask(id, { project_id: filed.task.before });
    }
    return true;
  }
  if (filed.recipe) {
    const host = hostFor(store);
    if (!host?.running.has(RECIPES)) return false;
    await host.deleteRecord(RECIPES, RECIPES, filed.recipe);
    return true;
  }
  if (!filed.pageId) return true;
  const id = store.serverId(filed.pageId);
  if (filed.appended == null) {
    await store.archivePage(id);
    return true;
  }
  const body = await bodyOf(store, id);
  const next = body == null ? null : withoutJournalEntry(body, filed.appended);
  if (next == null) return false;
  await store.updatePage(id, { body: next });
  return true;
}
