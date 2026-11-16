import { addDays } from "./calendar";
import { isoDate } from "./format";

// Day and time phrases in a line of text, read with the date and time rules
// of the server's capture parser (crates/aquamarine-server/src/routes/captures.rs)
// so a note and quick capture agree on what "Friday" means. Parsed on the
// device: note text is never sent to find them.

export interface DatePhrase {
  from: number;
  to: number;
  // YYYY-MM-DD, or null when the phrase names only a time.
  date: string | null;
  // HH:MM in 24 hours, or null when the phrase names only a day.
  time: string | null;
  // The rule that named the day, which decides how sure a match is.
  day: "relative" | "today" | "weekday" | "week" | "iso" | "month_day" | null;
}

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const DAY_NAMES = WEEKDAYS.join("|");

// The capture parser's order; an earlier rule claims its text first.
const RULES: { pattern: RegExp; read: (m: RegExpExecArray, today: string) => Omit<DatePhrase, "from" | "to"> | null }[] = [
  {
    pattern: /\b(?:at[\t ]+)?(\d{1,2})(?::(\d{2}))?[\t ]?(am|pm)\b/gi,
    read: (m) => {
      const hour = Number(m[1]);
      const minute = m[2] ? Number(m[2]) : 0;
      if (hour < 1 || hour > 12 || minute > 59) return null;
      return { date: null, time: clock((hour % 12) + (m[3].toLowerCase() === "pm" ? 12 : 0), minute), day: null };
    }
  },
  {
    pattern: /\bat[\t ]+(\d{1,2}):(\d{2})\b/gi,
    read: (m) => {
      const hour = Number(m[1]);
      const minute = Number(m[2]);
      return hour <= 23 && minute <= 59 ? { date: null, time: clock(hour, minute), day: null } : null;
    }
  },
  {
    pattern: /\b(\d{4})-(\d{2})-(\d{2})\b/g,
    read: (m) => {
      const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
      const date = new Date(y, mo - 1, d);
      return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d ? { date: isoDate(date), time: null, day: "iso" } : null;
    }
  },
  {
    pattern: /\b(today|tomorrow|tmr|tmrw)\b/gi,
    read: (m, today) => (m[1].toLowerCase() === "today" ? { date: today, time: null, day: "today" } : { date: addDays(today, 1), time: null, day: "relative" })
  },
  {
    pattern: new RegExp(`\\b(?:on[\\t ]+|next[\\t ]+)?(${DAY_NAMES})\\b`, "gi"),
    read: (m, today) => ({ date: nextWeekday(today, m[1].toLowerCase()), time: null, day: "weekday" })
  },
  {
    pattern: /\bnext week\b/gi,
    read: (_m, today) => {
      const [y, mo, d] = today.split("-").map(Number);
      const fromMonday = (new Date(y, mo - 1, d).getDay() + 6) % 7;
      return { date: addDays(today, 7 - fromMonday), time: null, day: "week" };
    }
  },
  {
    pattern: /\b(?:by|due)[\t ]+(\d{1,2})(?:st|nd|rd|th)?\b/gi,
    read: (m, today) => {
      const day = Number(m[1]);
      return day >= 1 && day <= 31 ? { date: dayOfMonth(today, day), time: null, day: "month_day" } : null;
    }
  }
];

function clock(hour: number, minute: number) {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

// The next such weekday after today, a week on when it is today.
function nextWeekday(today: string, name: string) {
  const [y, m, d] = today.split("-").map(Number);
  const fromMonday = (new Date(y, m - 1, d).getDay() + 6) % 7;
  return addDays(today, (WEEKDAYS.indexOf(name) - fromMonday + 7) % 7 || 7);
}

// That day of this month (at most the 28th), or of next month once it has passed.
function dayOfMonth(today: string, day: number) {
  const [y, m, d] = today.split("-").map(Number);
  const wanted = Math.min(day, 28);
  return isoDate(wanted < d ? new Date(y, m, wanted) : new Date(y, m - 1, wanted));
}

// Text that may sit between a day and a time of one phrase: "Friday 3pm",
// "tomorrow at 15:00", "3pm on Friday", "Friday, 3pm".
const JOIN = /^[\t ]*(?:,[\t ]*)?(?:at[\t ]+|on[\t ]+)?$/i;

// The phrases in `text`, in order, a day and a time next to each other
// read as one. `today` is YYYY-MM-DD.
export function datePhrases(text: string, today = isoDate(new Date())): DatePhrase[] {
  const found: DatePhrase[] = [];
  for (const rule of RULES) {
    rule.pattern.lastIndex = 0;
    for (let m = rule.pattern.exec(text); m; m = rule.pattern.exec(text)) {
      const from = m.index;
      const to = from + m[0].length;
      if (found.some((f) => from < f.to && to > f.from)) continue;
      const read = rule.read(m, today);
      if (read) found.push({ from, to, ...read });
    }
  }
  found.sort((a, b) => a.from - b.from);
  const joined: DatePhrase[] = [];
  for (const phrase of found) {
    const last = joined[joined.length - 1];
    if (last && JOIN.test(text.slice(last.to, phrase.from)) && (last.date == null) !== (phrase.date == null) && (last.time == null) !== (phrase.time == null)) {
      joined[joined.length - 1] = { from: last.from, to: phrase.to, date: last.date ?? phrase.date, time: last.time ?? phrase.time, day: last.day ?? phrase.day };
    } else {
      joined.push(phrase);
    }
  }
  return joined;
}
