import type { IntentTask, Reading } from "../quick_parse";

// What a paste into a note could also become (plan B3): its list lines as
// tasks, a lone web address as a link card, a line naming a day as an
// event. Days, times and task fields are read by the core's parser
// (`read`, quick_parse.ts `readingsOf`); only list markers and web
// addresses are read here. Nothing here changes the note.

export type EventReading = Extract<Reading, { kind: "event" }>;

export interface PastedItem {
  // The words of the line without its list marker or box.
  text: string;
  task: IntentTask;
}

export type PasteOffer =
  | { kind: "tasks"; items: PastedItem[]; p: number }
  | { kind: "event"; line: string; event: EventReading; p: number }
  | { kind: "card"; url: string; written: string; p: number };

// A paste longer than these is a document, read as nothing.
export const MAX_CHARS = 20_000;
export const MAX_LINES = 200;
// More list lines than this are not offered as tasks.
export const MAX_TASKS = 50;
// Lines read for an event, from the top; each is one parser call.
export const EVENT_LINES = 10;
// Longer lines are prose, never an event.
const EVENT_LINE_CHARS = 200;
// The composer's "sure" score (composer_readings.ts SURE).
const SURE = 70;
// Unmarked lines read as a list when each is this short.
const SHORT_CHARS = 60;
const SHORT_WORDS = 8;

// A bullet, a number or letter with "." or ")", or a box, then a space.
// Group 1: the box's mark when there is one.
const MARKER = /^\s*(?:(?:[-*+•◦▪▫‣⁃●○■–—·]|\(?\d{1,3}[.)]|\(?[a-z][.)])\s+)?(?:\[([ xX]?)\]\s+|([☐☑☒□✓✔])\s*)?/;
const DONE_BOX = /^[xX☑☒✓✔]$/;

export interface MarkedLine { text: string; marked: boolean; box: boolean; done: boolean }

// The line's words without a list marker, and what marker it had.
export function listLine(line: string): MarkedLine {
  const m = MARKER.exec(line)!;
  const mark = m[1] ?? m[2];
  const text = line.slice(m[0].length).trim();
  return { text, marked: m[0].trim().length > 0 && text.length > 0, box: mark !== undefined, done: !!mark && DONE_BOX.test(mark) };
}

const FILE_ENDINGS = new Set(["md", "txt", "pdf", "png", "jpg", "jpeg", "gif", "webp", "svg", "js", "ts", "tsx", "jsx", "py", "rs", "go", "rb", "json", "html", "htm", "css", "zip", "doc", "docx", "xls", "xlsx", "csv", "sh", "toml", "yaml", "yml", "lock", "log", "exe", "dmg"]);
const COMMON_ENDINGS = new Set(["com", "org", "net", "io", "dev", "app", "co", "ai", "me", "uk", "au", "nz", "ca", "us", "de", "fr", "nl", "jp", "edu", "gov", "info", "xyz", "so", "gg", "tv", "fm", "ly", "page", "site", "blog", "news", "wiki"]);
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,24})(?::\d{1,5})?(?=$|[/?#])/i;

// The https address a line that is only a web address names, or null.
// "example.com/a", "www.example.com" and "https://…" count; "http://"
// does not, since the server reads https pages only, nor does a file name
// such as "notes.md".
export function webAddress(line: string): string | null {
  let s = line.trim().replace(/^<(.+)>$/, "$1");
  const md = /^\[([^\]\n]*)\]\(([^)\s]+)\)$/.exec(s);
  if (md && (md[1] === md[2] || !md[1])) s = md[2];
  if (!s || /\s/.test(s)) return null;
  s = s.replace(/[.,;:!?]+$/, "");
  if (s.endsWith(")") && (s.match(/\(/g)?.length ?? 0) < (s.match(/\)/g)?.length ?? 0)) s = s.slice(0, -1);
  if (/^https:\/\//i.test(s)) return HOST.test(s.slice(8)) ? s : null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return null;
  const host = HOST.exec(s);
  if (!host) return null;
  const ending = host[1].toLowerCase();
  const rest = s.slice(host[0].length);
  if (FILE_ENDINGS.has(ending) && !/^www\./i.test(s)) return null;
  if (!/^www\./i.test(s) && !rest && !COMMON_ENDINGS.has(ending)) return null;
  return `https://${s}`;
}

const plainTask = (title: string): IntentTask => ({ title, due_on: null, scheduled_at: null, duration_minutes: null, priority: 0, tags: [], project_id: null, recurrence: null, location: null });

// The line's first task as the parser reads it, or the words as its title.
function taskOf(text: string, read: (line: string) => Reading[]): IntentTask {
  const r = read(text).find((x): x is Extract<Reading, { kind: "task" }> => x.kind === "task");
  const t = r?.tasks[0];
  return t && t.title.trim() ? t : plainTask(text);
}

const isShort = (line: string) => line.length <= SHORT_CHARS && line.split(/\s+/).length <= SHORT_WORDS && !/[.!?;,]$/.test(line) && !/^#{1,6}\s/.test(line) && !/^>/.test(line);

// What `text` could also become, at most one offer of each kind. `today`
// is YYYY-MM-DD: an event on a day before it is a record, not a plan.
export function pasteOffers(text: string, read: (line: string) => Reading[], today: string): PasteOffer[] {
  if (!text.trim() || text.length > MAX_CHARS) return [];
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
  if (lines.length > MAX_LINES) return [];
  const offers: PasteOffer[] = [];

  const urls = lines.map((l) => webAddress(listLine(l).text || l));
  const found = urls.filter((u): u is string => !!u);
  const cardAt = found.length === 1 ? urls.findIndex((u) => !!u) : -1;

  // Task lines: marked ones, or, with no marker anywhere, every line when
  // each is short (a first line ending in ":" leads in).
  const marked = lines.map(listLine);
  let itemsAt = marked.flatMap((m, i) => (m.marked && !m.done && !urls[i] ? [i] : []));
  let p = 0.9;
  const boxes = itemsAt.filter((i) => marked[i].box).length;
  if (itemsAt.length < 2 && !boxes) {
    itemsAt = [];
    const body = lines.length > 1 && lines[0].trim().endsWith(":") ? lines.slice(1) : lines;
    const start = lines.length - body.length;
    if (body.length >= 2 && !marked.some((m) => m.marked) && body.every((l, i) => !urls[start + i] && isShort(l.trim()))) {
      itemsAt = body.map((_l, i) => start + i);
      p = 0.6;
    }
  }
  // One line the parser is sure is a task ("call the dentist fri 3pm").
  if (!itemsAt.length && lines.length === 1 && !urls[0]) {
    const r = read(marked[0].text || lines[0].trim()).find((x): x is Extract<Reading, { kind: "task" }> => x.kind === "task");
    if (r && r.score >= SURE && r.tasks[0]?.title.trim()) {
      itemsAt = [0];
      p = r.score / 100;
    }
  }
  if (itemsAt.length && itemsAt.length <= MAX_TASKS) {
    // An item with a time on a day already gone is a record, not a plan.
    const items = itemsAt
      .map((i) => ({ text: marked[i].text, task: taskOf(marked[i].text, read) }))
      .filter(({ task }) => !task.scheduled_at || task.scheduled_at.slice(0, 10) >= today);
    if (items.length) offers.push({ kind: "tasks", items, p });
  }

  // The first line, among the first EVENT_LINES that are not tasks or the
  // address, the parser is sure names an event on a day to come.
  const skip = new Set(itemsAt);
  let tried = 0;
  for (let i = 0; i < lines.length && tried < EVENT_LINES; i++) {
    if (skip.has(i) || urls[i] || marked[i].done) continue;
    const line = marked[i].text || lines[i].trim();
    if (line.length > EVENT_LINE_CHARS) continue;
    tried++;
    const event = read(line).find((r): r is EventReading & { score: number } => r.kind === "event");
    if (event?.date && event.score >= SURE && event.date >= today) {
      offers.push({ kind: "event", line, event, p: event.score / 100 });
      break;
    }
  }

  if (cardAt >= 0) offers.push({ kind: "card", url: found[0], written: lines[cardAt].trim(), p: 0.8 });
  return offers;
}
