import { fmtDayLabel, titleDay } from "./format";

const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DAY = "(\\d{1,2})(?:st|nd|rd|th)?";
const YEAR = "(?:,?\\s+(\\d{4}))?";
// "21 November", "21st of Nov 2026", "November 21", "Nov 21, 2026", at the
// end of the text with only spaces after them.
const DAY_MONTH = new RegExp(`(?<![\\p{L}\\p{N}])${DAY}\\s+(?:of\\s+)?${MONTH}${YEAR}\\s*$`, "iu");
const MONTH_DAY = new RegExp(`(?<![\\p{L}\\p{N}])${MONTH}\\s+${DAY}${YEAR}\\s*$`, "iu");
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

// The text before a bare link to `title`, split into what stays and the
// words that become the link's, when it ends with `title`'s day in words.
// Words without a year match any year.
export function mergeDateWords(before: string, title: string): { before: string; words: string } | null {
  const day = titleDay(title);
  if (!day) return null;
  const same = (date: string, month: string, year: string | undefined) =>
    +date === day.getDate() && MONTHS.indexOf(month.slice(0, 3).toLowerCase()) === day.getMonth() && (!year || +year === day.getFullYear());
  const dm = DAY_MONTH.exec(before);
  const md = MONTH_DAY.exec(before);
  const at = dm && same(dm[1], dm[2], dm[3]) ? dm.index : md && same(md[2], md[1], md[3]) ? md.index : -1;
  return at < 0 ? null : { before: before.slice(0, at), words: before.slice(at).trim() };
}

// A bare day in running text, "2026-11-21", not part of a path, a file
// name, a time or a longer number.
const PROSE_DAY = /(?<![\p{L}\p{N}_/.:-])\d{4}-\d{2}-\d{2}(?![\p{L}\p{N}_/-]|[.:][\p{L}\p{N}])/gu;

function datesIn(text: string) {
  return text.replace(PROSE_DAY, (ymd) => { const day = titleDay(ymd); return day ? fmtDayLabel(day) : ymd; });
}

// Plain text from the AI with each bare ISO day shown in the workspace's
// date format; text between backticks stays as written. For display only.
export function proseDates(text: string) {
  return text.split(/(`+[^`]*?`+)/).map((part, i) => (i % 2 ? part : datesIn(part))).join("");
}

// proseDates for rendered HTML: every text node outside code and links.
export function proseDatesIn(root: ParentNode) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!(n.parentElement?.closest("code, pre, a, kbd"))) nodes.push(n as Text);
  }
  for (const n of nodes) {
    const next = datesIn(n.data);
    if (next !== n.data) n.data = next;
  }
}

// The spans of Markdown source that are a day in words read as one with the
// bare daily-note link after them, from the words up to the link.
export function dateWordSpans(source: string): { from: number; to: number }[] {
  const spans: { from: number; to: number }[] = [];
  for (const m of source.matchAll(/(?<!!)\[\[(\d{4}-\d{2}-\d{2})\]\]/g)) {
    const merged = mergeDateWords(source.slice(0, m.index), m[1]);
    if (merged) spans.push({ from: merged.before.length, to: m.index });
  }
  return spans;
}
