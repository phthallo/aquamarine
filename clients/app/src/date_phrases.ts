import { addDays } from "./calendar";
import { isoDate } from "./format";
import { typoDistance, typoOf } from "./fuzzy";

// Day and time phrases in a line of text, read with the date and time rules
// of the server's capture parser (crates/aquamarine-server/src/routes/captures.rs)
// so a note and quick capture agree on what "Friday" means, plus the
// shorthand people write in notes ("fri", "tmrw", "3p", "2-4pm", "11/20").
// Parsed on the device: note text is never sent to find them.

export interface DatePhrase {
  from: number;
  to: number;
  // YYYY-MM-DD, or null when the phrase names only a time.
  date: string | null;
  // HH:MM in 24 hours, or null when the phrase names only a day.
  time: string | null;
  // The end of a time range ("2-4pm"), HH:MM.
  end?: string | null;
  // The rule that named the day, which decides how sure a match is.
  day: "relative" | "today" | "weekday" | "week" | "iso" | "month_day" | null;
}

// How a numeric date like 11/20 is read: the user's date format when it
// names an order, else only when one part is over 12.
export type DateOrder = "mdy" | "dmy" | null;

export function dateOrder(format: string | null | undefined): DateOrder {
  if (format === "mdy" || format === "month_day") return "mdy";
  if (format === "dmy" || format === "day_month") return "dmy";
  return null;
}

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
// Short forms of each day. "mon", "wed", "sat" and "sun" are also words, so
// they count only after "on", "next", "this", "by" or "due".
const SHORT: Record<string, string> = { tue: "tuesday", tues: "tuesday", weds: "wednesday", thu: "thursday", thur: "thursday", thurs: "thursday", fri: "friday" };
const WORDLIKE: Record<string, string> = { mon: "monday", wed: "wednesday", sat: "saturday", sun: "sunday" };
const DAY_NAMES = [...WEEKDAYS, ...Object.keys(SHORT)].join("|");
const PART_OF_DAY = "(?:[\\t ]+(?:am|pm|morning|afternoon|evening|night))?";
// Words before a day that make it a date: "on wed", "nxt sat", "b4 fri".
const DAY_LEAD = "on|next|nxt|this|by|due|before|b4|until|till";
// Misspellings too far from the word for the typo rule.
const MISSPELT: Record<string, string> = { "2moro": "tomorrow", "2morro": "tomorrow", "2morrow": "tomorrow", "2mrw": "tomorrow", tmrrw: "tomorrow", tomoz: "tomorrow", wensday: "wednesday", wendsday: "wednesday", wenesday: "wednesday" };
// Real words a typo away from a day: "sundae", "Frida", "sundry".
const NOT_DAYS = new Set(["sundae", "sundry", "sunray", "sunway", "sunay", "sunda", "monda", "munday", "frida", "thursby", "thurstan", "saturnal", "saturity", "tomorrower"]);

// The day or "tomorrow" a word written with a typo stands for: "fridy",
// "firday", "tomorow", "thrusday". Null when it is close to none, to two
// days alike, or is a real word or a plural.
export function typoDay(word: string): string | null {
  const w = word.toLowerCase();
  if (MISSPELT[w]) return MISSPELT[w];
  if (NOT_DAYS.has(w) || w.endsWith("s")) return null;
  const close = [...WEEKDAYS, "tomorrow"].map((t) => ({ t, d: typoOf(w, t) ? typoDistance(w, t) : Infinity })).filter((x) => x.d < Infinity).sort((a, b) => a.d - b.d);
  if (!close.length || (close.length > 1 && close[1].d === close[0].d)) return null;
  return close[0].t;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_NAMES = "january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec";

// "may" and "march" are also words ("act 3 may be", "march 3 miles"): as
// months they need an ordinal, "of", a year, or "on", "by" or "due" before.
function wordMonth(m: RegExpExecArray) {
  if (!/\b(?:may|march|mar)\b/i.test(m[0])) return false;
  if (/\d(?:st|nd|rd|th)\b|\bof\b|\d{4}/i.test(m[0])) return false;
  return !/\b(?:on|by|due|until|till|before)[\t ]+$/i.test(m.input.slice(0, m.index));
}

// A day of a named month, the next one from today unless a year is given.
function monthDay(today: string, month: string, day: string, year: string | undefined): Read {
  const m = MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1;
  const [y] = today.split("-").map(Number);
  const date = realDate(year ? Number(year) : y, m, Number(day));
  if (!date) return null;
  if (!year && date < today) {
    const next = realDate(y + 1, m, Number(day));
    return next ? { date: next, time: null, day: "month_day" } : null;
  }
  return { date, time: null, day: "month_day" };
}

type Read = Omit<DatePhrase, "from" | "to"> | null;
type Rule = { pattern: RegExp; read: (m: RegExpExecArray, today: string, order: DateOrder) => Read };

const hourOf = (h: string, meridiem: string | undefined) => {
  const hour = Number(h);
  if (!meridiem) return hour;
  if (hour < 1 || hour > 12) return NaN;
  return (hour % 12) + (meridiem[0].toLowerCase() === "p" ? 12 : 0);
};

// An earlier rule claims its text first; the capture parser's rules keep
// their order.
const RULES: Rule[] = [
  {
    pattern: /\b(\d{4})-(\d{2})-(\d{2})\b/g,
    read: (m) => {
      const date = realDate(Number(m[1]), Number(m[2]), Number(m[3]));
      return date ? { date, time: null, day: "iso" } : null;
    }
  },
  {
    // "december 4th", "Dec 4", "dec 4, 2027".
    pattern: new RegExp(`\\b(${MONTH_NAMES})\\.?[\\t ]+(\\d{1,2})(?:st|nd|rd|th)?(?:,?[\\t ]+(\\d{4}))?\\b(?![:/.]\\d)`, "gi"),
    read: (m, today) => (wordMonth(m) ? null : monthDay(today, m[1], m[2], m[3]))
  },
  {
    // "4th december", "4 dec", "the 4th of december".
    pattern: new RegExp(`\\b(?:the[\\t ]+)?(\\d{1,2})(?:st|nd|rd|th)?[\\t ]+(?:of[\\t ]+)?(${MONTH_NAMES})\\b(?:,?[\\t ]+(\\d{4})\\b)?`, "gi"),
    read: (m, today) => (wordMonth(m) ? null : monthDay(today, m[2], m[1], m[3]))
  },
  {
    // "2-4pm", "9–10:30", "11am-1pm". Without am/pm or minutes it may be
    // anything ("pages 2-4"), so one of them must be there.
    pattern: /\b(\d{1,2})(?::(\d{2}))?[\t ]?(am|pm|a|p)?[\t ]?[-–][\t ]?(\d{1,2})(?::(\d{2}))?[\t ]?(am|pm|a|p)?\b/gi,
    read: (m) => {
      if (!m[3] && !m[6] && !m[2] && !m[5]) return null;
      const endHour = hourOf(m[4], m[6]);
      // "2-4pm": the start takes the end's am or pm, unless that puts it after the end ("11-1pm").
      let startHour = hourOf(m[1], m[3] ?? m[6]);
      if (!m[3] && m[6] && startHour > endHour) startHour = hourOf(m[1], m[6].toLowerCase().startsWith("p") ? "am" : "pm");
      const [sm, em] = [Number(m[2] ?? 0), Number(m[5] ?? 0)];
      if (!(startHour <= 23 && endHour <= 23 && sm <= 59 && em <= 59)) return null;
      return { date: null, time: clock(startHour, sm), end: clock(endHour, em), day: null };
    }
  },
  {
    // "5pm", "3p", "9:30a", "at 5pm", "@ 5pm". A bare "a" needs minutes ("flat 3a").
    pattern: /(?:\b(?:at[\t ]+)|@[\t ]*)?\b(\d{1,2})(?::(\d{2}))?[\t ]?(am|pm|p|a)\b/gi,
    read: (m) => {
      if (m[3].toLowerCase() === "a" && !m[2]) return null;
      const hour = hourOf(m[1], m[3]);
      const minute = m[2] ? Number(m[2]) : 0;
      return hour >= 0 && hour <= 23 && minute <= 59 ? { date: null, time: clock(hour, minute), day: null } : null;
    }
  },
  {
    // "2:30" without am or pm: 1 to 6 is afternoon, as people mean it in
    // a plan; "02:30" is as written.
    pattern: /(?:\b(?:at[\t ]+)|@[\t ]*)?\b(\d{1,2}):(\d{2})\b/gi,
    read: (m) => {
      const hour = Number(m[1]);
      const minute = Number(m[2]);
      const afternoon = m[1].length === 1 && hour >= 1 && hour <= 6;
      return hour <= 23 && minute <= 59 ? { date: null, time: clock(afternoon ? hour + 12 : hour, minute), day: null } : null;
    }
  },
  {
    // "@ 5": 1 to 7 is afternoon or evening, 8 to 11 morning, as people
    // mean it in a plan.
    pattern: /@[\t ]*(\d{1,2})\b(?![:.]\d)/g,
    read: (m) => {
      const hour = Number(m[1]);
      if (hour < 1 || hour > 23) return null;
      return { date: null, time: clock(hour <= 7 ? hour + 12 : hour, 0), day: null };
    }
  },
  {
    // "3ish", "at 3ish": as "@ 5", 1 to 7 is afternoon or evening.
    pattern: /(?:\bat[\t ]+)?\b(\d{1,2})[\t ]?ish\b/gi,
    read: (m) => {
      const hour = Number(m[1]);
      if (hour < 1 || hour > 12) return null;
      return { date: null, time: clock(hour <= 7 ? hour + 12 : hour, 0), day: null };
    }
  },
  {
    // "at 3" ending its clause or followed by a day: "drinks friday at 3",
    // "meet at 3 tmrw", but not "at 3 tables".
    pattern: /\bat[\t ]+(\d{1,2})\b(?![:.]?\d)/gi,
    read: (m) => {
      const hour = Number(m[1]);
      const rest = m.input.slice(m.index + m[0].length);
      if (hour < 1 || hour > 12 || !(/^[\t ]*(?:$|[,.;!?)\]-])/.test(rest) || dayWordAhead(rest))) return null;
      return { date: null, time: clock(hour <= 7 ? hour + 12 : hour, 0), day: null };
    }
  },
  {
    pattern: /\b(?:at[\t ]+)?(noon|midday|midnight)\b/gi,
    read: (m) => ({ date: null, time: m[1].toLowerCase() === "midnight" ? "00:00" : "12:00", day: null })
  },
  {
    pattern: /\b(today|tdy|tomorrow|tmr|tmrw)\b/gi,
    read: (m, today) => (/^t(oday|dy)$/i.test(m[1]) ? { date: today, time: null, day: "today" } : { date: addDays(today, 1), time: null, day: "relative" })
  },
  {
    pattern: /\b(?:by[\t ]+)?(eod|eow|eom|end of (?:the )?(?:day|week|month))\b/gi,
    read: (m, today) => {
      const what = m[1].toLowerCase();
      // A deadline, unlike "today" in a sentence.
      if (what === "eod" || what.endsWith("day")) return { date: today, time: null, day: "relative" };
      if (what === "eow" || what.endsWith("week")) return { date: weekdayFrom(today, "friday", true), time: null, day: "relative" };
      const [y, mo] = today.split("-").map(Number);
      return { date: isoDate(new Date(y, mo, 0)), time: null, day: "relative" };
    }
  },
  {
    pattern: new RegExp(`\\b(?:on[\\t ]+|next[\\t ]+|nxt[\\t ]+)?(${DAY_NAMES})\\b${PART_OF_DAY}`, "gi"),
    read: (m, today) => ({ date: weekdayFrom(today, dayName(m[1])), time: null, day: "weekday" })
  },
  {
    // "mon", "wed", "sat" and "sun" are also words, so they count only
    // after a word like "on" or "by", before a time ("wed 3pm"), written
    // as an abbreviation ("wed."), or as a line's label ("mon: gym").
    pattern: new RegExp(`\\b(?:(${DAY_LEAD})[\\t ]+)?(${Object.keys(WORDLIKE).join("|")})\\b${PART_OF_DAY}`, "gi"),
    read: (m, today) => (m[1] || dateContext(m) ? { date: weekdayFrom(today, dayName(m[2])), time: null, day: "weekday" } : null)
  },
  {
    // A day or "tomorrow" written with a typo: "fridy", "on saterday", "2moro".
    pattern: new RegExp(`\\b(?:(${DAY_LEAD})[\\t ]+)?(2?[a-z]{3,})\\b${PART_OF_DAY}`, "gi"),
    read: (m, today) => {
      const day = typoDay(m[2]);
      if (!day) return null;
      return day === "tomorrow" ? { date: addDays(today, 1), time: null, day: "relative" } : { date: weekdayFrom(today, day), time: null, day: "weekday" };
    }
  },
  {
    pattern: /\b(?:next|nxt)[\t ]+(?:week|wk)\b/gi,
    read: (_m, today) => {
      const [y, mo, d] = today.split("-").map(Number);
      const fromMonday = (new Date(y, mo - 1, d).getDay() + 6) % 7;
      return { date: addDays(today, 7 - fromMonday), time: null, day: "week" };
    }
  },
  {
    pattern: /\bin[\t ]+(\d{1,2}|a|an|one|two|three|four|five|six|seven)[\t ]+(days?|wks?|weeks?)\b/gi,
    read: (m, today) => {
      const words = ["a", "one", "two", "three", "four", "five", "six", "seven"];
      const n = /\d/.test(m[1]) ? Number(m[1]) : m[1].toLowerCase() === "an" ? 1 : Math.max(1, words.indexOf(m[1].toLowerCase()));
      return { date: addDays(today, m[2].toLowerCase().startsWith("d") ? n : n * 7), time: null, day: "relative" };
    }
  },
  {
    // 11/20, 20/11/2026. The year, when left out, is the next time that day comes.
    pattern: /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b(?!\/)/g,
    read: (m, today, order) => {
      const [a, b] = [Number(m[1]), Number(m[2])];
      // "1/2 cup", "3/4 done".
      if (!m[3] && a < b && a <= 3 && b <= 8) return null;
      const mdy = order ? order === "mdy" : a <= 12 && b > 12 ? true : b <= 12 && a > 12 ? false : null;
      if (mdy == null) return null;
      const [month, day] = mdy ? [a, b] : [b, a];
      const [ty] = today.split("-").map(Number);
      if (m[3]) {
        const date = realDate(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]), month, day);
        return date ? { date, time: null, day: "iso" } : null;
      }
      const date = realDate(ty, month, day);
      if (!date) return null;
      return { date: date < today ? realDate(ty + 1, month, day) : date, time: null, day: "iso" };
    }
  },
  {
    pattern: /\b(?:by|due)[\t ]+(?:the[\t ]+)?(\d{1,2})(?:st|nd|rd|th)?\b(?!\/)/gi,
    read: (m, today) => {
      const day = Number(m[1]);
      return day >= 1 && day <= 31 ? { date: dayOfMonth(today, day), time: null, day: "month_day" } : null;
    }
  }
];

// A time right after a word: "wed 3pm", "sat @ 5", "mon at 9:30".
const TIME_AFTER = /^[\t ]*(?:,[\t ]*)?(?:(?:at[\t ]+|@[\t ]*)\d{1,2}\b|\d{1,2}:\d{2}\b|\d{1,2}(?::\d{2})?[\t ]?(?:am|pm|a|p)\b)/i;

// Whether a word that is also an ordinary word reads as a date where it is.
function dateContext(m: RegExpExecArray) {
  const rest = m.input.slice(m.index + m[0].length);
  const head = m.input.slice(0, m.index);
  return TIME_AFTER.test(rest) || /^\.(?:\s|$)/.test(rest) || (/^:/.test(rest) && /^\s*(?:[-*+]\s+)?$/.test(head));
}

// Whether the text starts with a word naming a day: "at 3 tmrw".
function dayWordAhead(rest: string) {
  const word = rest.match(/^[\t ]+(?:on[\t ]+)?(2?[a-z]+)/i)?.[1].toLowerCase();
  if (!word) return false;
  return /^(?:today|tdy|tonight|tomorrow|tmrw?|next|nxt|this)$/.test(word) || WEEKDAYS.includes(word) || word in SHORT || word in WORDLIKE || !!typoDay(word);
}

function clock(hour: number, minute: number) {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function realDate(y: number, m: number, d: number) {
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d ? isoDate(date) : null;
}

function dayName(word: string) {
  const w = word.toLowerCase();
  return SHORT[w] ?? WORDLIKE[w] ?? w;
}

// The next such weekday after today, a week on when it is today, or today
// itself when `orToday`.
function weekdayFrom(today: string, name: string, orToday = false) {
  const [y, m, d] = today.split("-").map(Number);
  const fromMonday = (new Date(y, m - 1, d).getDay() + 6) % 7;
  const ahead = (WEEKDAYS.indexOf(name) - fromMonday + 7) % 7;
  return addDays(today, ahead || (orToday ? 0 : 7));
}

// That day of this month (at most the 28th), or of next month once it has passed.
function dayOfMonth(today: string, day: number) {
  const [y, m, d] = today.split("-").map(Number);
  const wanted = Math.min(day, 28);
  return isoDate(wanted < d ? new Date(y, m, wanted) : new Date(y, m - 1, wanted));
}

// Text that may sit between a day and a time of one phrase: "Friday 3pm",
// "tomorrow at 15:00", "3pm on Friday", "Friday, 3pm".
const JOIN = /^[\t ]*(?:,[\t ]*)?(?:at[\t ]+|on[\t ]+|@[\t ]*)?$/i;

// The phrases in `text`, in order, a day and a time next to each other
// read as one. `today` is YYYY-MM-DD.
export function datePhrases(text: string, today = isoDate(new Date()), order: DateOrder = null): DatePhrase[] {
  const found: DatePhrase[] = [];
  for (const rule of RULES) {
    rule.pattern.lastIndex = 0;
    for (let m = rule.pattern.exec(text); m; m = rule.pattern.exec(text)) {
      const from = m.index;
      const to = from + m[0].length;
      if (found.some((f) => from < f.to && to > f.from)) continue;
      // "tomorrow's plan": part of a longer word, as the server reads it.
      if (/^['’]\p{L}/u.test(text.slice(to))) continue;
      const read = rule.read(m, today, order);
      if (read) found.push({ from, to, ...read });
    }
  }
  found.sort((a, b) => a.from - b.from);
  const joined: DatePhrase[] = [];
  for (const phrase of found) {
    const last = joined[joined.length - 1];
    if (last && JOIN.test(text.slice(last.to, phrase.from)) && (last.date == null) !== (phrase.date == null) && (last.time == null) !== (phrase.time == null)) {
      joined[joined.length - 1] = { from: last.from, to: phrase.to, date: last.date ?? phrase.date, time: last.time ?? phrase.time, end: last.end ?? phrase.end ?? null, day: last.day ?? phrase.day };
    } else {
      joined.push(phrase);
    }
  }
  // A day and a time a few words apart in one clause ("webinar 9am GMT
  // fri", "mondy standup 9am") are one plan: the time goes with the day.
  for (let i = 0; i + 1 < joined.length; i++) {
    const [a, b] = [joined[i], joined[i + 1]];
    const gap = text.slice(a.to, b.from);
    if ((a.date == null) === (b.date == null) || (a.time == null) === (b.time == null) || !APART.test(gap) || (gap.match(/[\p{L}\p{N}]+/gu) ?? []).length > 3) continue;
    const [day, time] = a.date ? [a, b] : [b, a];
    joined.splice(i, 2, { ...day, time: time.time, end: time.end ?? null });
  }
  return joined;
}

// Words between a day and a time of one plan: no sentence or item break.
const APART = /^(?![\s\S]*\b(?:and|then|or)\b)[^.!?;,+&\n]*$/i;
