// The end-of-day look through the journal: the day's entries that no task
// links to go to the suggestion model once, and the tasks it finds are
// listed in the capture chat to add with one click.
import { dismissedElsewhere } from "./suggest_decisions";
import { isLocal, type Store } from "./store";
import type { AiSuggestion } from "./types";
import { journalEntries } from "./journal";
import { LINK_LINE, linkWords } from "./journal_links";
import { MAX_CHARS, MAX_PARAGRAPHS, paragraphHash } from "./ai_suggest";
import { aiSuggestionsOn, savedAiSuggestions, savedAutonomy } from "./suggest_setting";
import { pickCandidates, withoutBox } from "./suggest_card";
import { isDismissed, namesDiffer, planSubject } from "./suggest_subject";
import { fromStamp, localStamp } from "./screens/suggest_records";
import { addDays } from "./calendar";
import { wallClock } from "./zone";
import { openTwin } from "./task_twin";
import { isClosed } from "./task_status";

export interface SweepItem {
  // The note editor's key for the same suggestion, so a dismissal in
  // either place holds in both.
  key: string;
  pageId: string;
  anchor: string;
  quote: string;
  title: string;
  due_on: string | null;
  scheduled_at: string | null;
}

// Below this the model is guessing, or the entry describes someone else's plan.
const AT_LEAST = 0.5;

const pad = (n: number) => String(n).padStart(2, "0");

// The day to look through now and the stamp of the last entry in it already
// looked through, or null. From `hour`, in the workspace's zone `tz`, it is
// today; before it, yesterday. `swept`: "YYYY-MM-DD HH:MM[:SS]", the last
// entry swept.
export function sweepDay(now: Date, today: string, hour: string, swept: string, tz?: string): { day: string; after: string | null } | null {
  if (!/^\d{2}:\d{2}$/.test(hour)) return null;
  const clock = wallClock(now, tz);
  const day = `${pad(clock.hour)}:${pad(clock.minute)}` >= hour ? today : addDays(today, -1);
  const [sweptDay = "", after = null] = swept.split(" ");
  if (sweptDay > day) return null;
  return { day, after: sweptDay === day ? after : null };
}

// The tasks the day's journal mentions after the entry stamped `after` that
// are not tasks yet, with the last entry's stamp; or null when this device
// could not look, so another device still can. Nothing is sent unless AI
// suggestions are on for notes, with the opt-in for an encrypted workspace
// sent along.
export async function journalSweep(store: Store, day: string, after: string | null): Promise<{ items: SweepItem[]; through: string | null } | null> {
  const page = store.pageByTitle(day);
  if (!page || page.template || isLocal(page.id)) return null;
  const allowed = await aiSuggestionsOn(store);
  if (!allowed.on || savedAutonomy(store).task === "off") return null;
  const body = page.body ?? (await store.loadPage(page.id)).body ?? "";
  const linked = new Set([...store.tasks.values()].filter((t) => t.page_id === page.id).map((t) => t.source_anchor));
  // Stamps are zero-padded, so they sort as text.
  const later = journalEntries(body).filter((e) => after == null || e.anchor > after);
  // An entry edited by hand can sit out of order.
  const through = later.map((e) => e.anchor).sort().at(-1) ?? null;
  const entries = later
    .filter((e) => !linked.has(e.anchor) && e.text.length <= MAX_CHARS)
    .map((e) => ({ ...e, sent: linkWords(withoutFiles(store, e.text)) }))
    .filter((e) => e.sent);
  if (!entries.length) return { items: [], through };
  const decided = await store.api.suggestionDecisions(page.id).catch(() => []);
  // Titles of an encrypted workspace's tasks stay on the device.
  const tasks = allowed.sealed ? [] : [...store.tasks.values()]
    .filter((t) => !isClosed(t) && !t.parent_id)
    .map((t) => ({ id: t.id, kind: "task" as const, title: t.title, ...(t.due_on ? { due: t.due_on } : t.scheduled_at ? { due: localStamp(t.scheduled_at).slice(0, 10) } : {}) }));
  const seen = new Set<string>();
  const items: SweepItem[] = [];
  // The server takes at most MAX_PARAGRAPHS at a time.
  for (let start = 0; start < entries.length; start += MAX_PARAGRAPHS) {
    // Turned off since the day was read, in this tab or another.
    if (savedAiSuggestions(store) === "off") return null;
    const batch = entries.slice(start, start + MAX_PARAGRAPHS);
    const candidates = pickCandidates(tasks, [day], batch.map((e) => e.sent).join("\n"), true);
    const answer = await store.api.aiSuggestions({
      page_id: page.id,
      // Hashed as the note editor hashes a paragraph with no lines above it.
      paragraphs: batch.map((e, i) => ({ id: String(i), text: e.sent, hash: paragraphHash(`${day}\n\n${e.text}`) })),
      anchor_date: day,
      note: { title: page.title },
      ...(candidates.length ? { candidates } : {}),
      ...(allowed.sealed ? { allow_sealed: true } : {})
    });
    for (const s of answer.suggestions) {
      const entry = batch[Number(s.paragraph_id)];
      if (!entry) continue;
      const quote = entry.sent.slice(s.span[0], s.span[1]);
      if (!wanted(s, quote, candidates) || openTwin(store, s.fields.title!)) continue;
      const key = `ai|task|${quote.toLowerCase()}`;
      const about = planSubject(s.fields, entry.sent, s.span[0], s.span[1]);
      if (seen.has(key) || isDismissed(decided, dismissedElsewhere(store)(), { key, kind: "task", text: quote, about }, () => entries.filter((e) => e !== entry).map((e) => e.sent))) continue;
      seen.add(key);
      items.push({ key, pageId: page.id, anchor: entry.anchor, quote, title: withoutBox(s.fields.title!), due_on: s.fields.due_on || null, scheduled_at: s.fields.scheduled_at || null });
    }
  }
  return { items, through };
}

// File names stay on the device, as when the entry was sent: embeds and
// links to attachments are left out. A link to a note such as "Release 0.2"
// only looks like one. A web page's title is not the person's words either.
const FILE_LINK = /!\[\[[^\]]*\]\]|\[\[([^\]|#]+\.[a-z0-9]{1,5})(?:\|[^\]]*)?\]\]/gi;
function withoutFiles(store: Store, text: string) {
  return text.split("\n").filter((line) => !LINK_LINE.test(line)).join("\n").replace(FILE_LINK, (link, title?: string) => (title && store.linkTarget(title) ? link : "")).replace(/ {2,}/g, " ").trim();
}

function wanted(s: AiSuggestion, quote: string, open: { id: string; title: string }[]) {
  if (s.kind !== "task" || !s.fields.title || s.confidence < AT_LEAST || (s.owner ?? 1) < AT_LEAST) return false;
  if (!s.same_as || s.same_as.p < AT_LEAST) return true;
  // The model may take a task for the same one although it names someone else.
  const same = open.find((t) => t.id === s.same_as!.id);
  return !!same && namesDiffer(quote, same.title);
}

// The task an item adds, linked to its entry.
export function sweepTask(item: SweepItem) {
  return {
    title: item.title,
    due_on: item.due_on,
    scheduled_at: item.scheduled_at ? fromStamp(item.scheduled_at).toISOString() : null,
    page_id: item.pageId,
    source_anchor: item.anchor
  };
}
