import type { Store } from "./store";
import type { AiContext, Page } from "./types";
import { isNoteOrCanvas } from "./page_kind";
import { noteTextAllowed, notesSealed } from "./suggest_setting";

// As the server's search-first pick (ask.rs `found`): five notes, each cut
// to 1,500 characters, matched by any word of the question, and a word of
// five letters or more also by its first four.
const LIMIT = 5;
const CHARS = 1_500;
const PREFIX_FROM = 5;
const PREFIX = 4;
const STOP = new Set("the and for are but not you all any can had her was one our out has him his how its may new now old see two who did get let say she too use what when where which while with from that this they them then than there their about would could should into over also just been were will your have does done doing".split(" "));

function words(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/\p{L}[\p{L}\p{N}']*/gu) ?? [])]
    .map((w) => w.replace(/['’]s?$/u, ""))
    .filter((w) => w.length >= 3 && !STOP.has(w));
}

// How well a note matches: each question word found counts, in the title
// three times. A long word also matches a word that starts the same.
function score(question: string[], page: Pick<Page, "title" | "body">): number {
  const title = new Set(words(page.title ?? ""));
  const body = new Set(words(page.body ?? ""));
  const has = (set: Set<string>, word: string) => set.has(word)
    || (word.length >= PREFIX_FROM && [...set].some((w) => w.startsWith(word.slice(0, PREFIX))));
  return question.reduce((sum, word) => sum + (has(title, word) ? 3 : 0) + (has(body, word) ? 1 : 0), 0);
}

// The notes this device found for `question`, where the server can't read
// them, and only under the person's capture opt-in. Elsewhere the server
// searches itself, so nothing is sent.
export async function foundNotes(store: Store, question: string): Promise<Pick<AiContext, "found_notes">> {
  if (!(await notesSealed(store)) || !(await noteTextAllowed(store))) return {};
  const asked = words(question);
  if (!asked.length) return {};
  // Their bodies decrypt onto this device as the notes load.
  await store.allNotes();
  const found = store.pageList
    .filter((p) => isNoteOrCanvas(p) && !p.template && !p.draft && !p.archived_at && !p.locked && p.body)
    .map((page) => ({ page, score: score(asked, page) }))
    .filter((f) => f.score > 0)
    .sort((a, b) => b.score - a.score || (b.page.updated_at ?? "").localeCompare(a.page.updated_at ?? ""))
    .slice(0, LIMIT)
    .map(({ page }) => ({ id: store.serverId(page.id), title: page.title ?? "", text: [...(page.body ?? "")].slice(0, CHARS).join("") }));
  return found.length ? { found_notes: found } : {};
}
