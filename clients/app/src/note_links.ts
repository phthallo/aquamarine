// How links to notes read. Daily notes are titled by their day
// ("2026-11-21"): a bare link to one reads as a date in the workspace's
// format, and one typed right after the same date in words ("on 21 November
// [[2026-11-21]]") becomes a link on those words, so the date is not shown
// twice. A Markdown link to a note's file, `[text](Folder/Note%20name.md)`,
// as Obsidian writes with wikilinks turned off, opens the note.
import { fmtDayLabel } from "./format";

// The title of the note a relative link to a `.md` file names, or null for
// any other address.
export function notePathTitle(href: string): string | null {
  if (/^([a-z][a-z\d+.-]*:|[#/?]|\\)/i.test(href)) return null;
  const path = href.replace(/[?#].*$/, "");
  let name: string;
  try { name = decodeURIComponent(path.slice(path.lastIndexOf("/") + 1)); } catch { return null; }
  // The workspace folder names a second note of the same title "Title (2).md".
  return /^.+\.md$/i.test(name) ? name.slice(0, -3).replace(/ \(\d+\)$/, "") : null;
}

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

// The day a daily note's title names, or null for any other title.
export function titleDay(title: string): Date | null {
  const m = ISO_DAY.exec(title.trim());
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
}

// What a reader sees of a link: its alias, else the date a daily note's
// title names, else the title.
export function linkText(title: string, alias?: string) {
  const shown = alias?.trim();
  if (shown) return shown;
  const day = titleDay(title);
  return day ? fmtDayLabel(day) : title;
}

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
