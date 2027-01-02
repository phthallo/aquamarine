import { createSignal, getListener } from "solid-js";
import { dayOf, toInput, wallClock } from "./zone";

// Time and duration formatting, following the workspace's time format.
export function fmtTime(at: string | null | undefined, timeFormat?: string, tz?: string) {
  const d = parseTime(at);
  if (!d) return "";
  const { hour, minute } = tz ? wallClock(d, tz) : { hour: d.getHours(), minute: d.getMinutes() };
  if (timeFormat === "12h") return `${hour % 12 || 12}:${two(minute)} ${hour < 12 ? "am" : "pm"}`;
  return `${two(hour)}:${two(minute)}`;
}

// A stored "09:00" in the workspace's time format.
export function fmtTimeOfDay(time: unknown, timeFormat: unknown): string {
  const [h, m] = String(time || "").split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return "";
  return timeFormat === "12h" ? `${h % 12 || 12}:${two(m)} ${h < 12 ? "am" : "pm"}` : `${two(h)}:${two(m)}`;
}

export function fmtMinutes(minutes: number | null | undefined) {
  if (!minutes) return "";
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

// How long before a task's time its reminder comes, whole days as days.
export function fmtBefore(minutes: number) {
  if (minutes === 0) return "At the time";
  return `${minutes % 1440 === 0 ? `${minutes / 1440} ${minutes === 1440 ? "day" : "days"}` : fmtMinutes(minutes)} before`;
}

// Clock style, as the web routine timer shows it: 4:05 or 1:02:10.
export function fmtClock(seconds: number) {
  const s = Math.abs(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const sign = seconds < 0 ? "-" : "";
  return h > 0 ? `${sign}${h}:${two(m)}:${two(sec)}` : `${sign}${m}:${two(sec)}`;
}

export function fmtSecondsShort(seconds: number) {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest === 0 ? `${h} h` : `${h} h ${rest} min`;
}

// When something that takes `seconds` finishes if it starts at `now`.
export function fmtDoneAround(seconds: number, now: number, timeFormat?: string, tz?: string) {
  return `done around ${fmtTime(new Date(now + seconds * 1000).toISOString(), timeFormat, tz)}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// The workspace's date_format preference. The store sets it whenever the
// account loads, so every date on screen follows it without each caller
// threading it through.
let dateFormat = "day_month";
export function setDateFormat(format: string) {
  dateFormat = format || "day_month";
}
// Its timezone and time_format, for titles written without the store.
let workspace: { timezone?: string | undefined; timeFormat?: string } = {};
export function setWorkspaceClock(timezone: string | undefined, timeFormat: string) {
  workspace = { timezone, timeFormat };
}
export const workspaceZone = () => workspace.timezone;
export const workspaceToday = () => dayOf(new Date(), workspace.timezone);
// The date of a time on the workspace's clock, as the functions below take it.
export const workspaceDate = (at: string) => localDay(toInput(new Date(at), workspace.timezone).slice(0, 10));
export const workspaceTimeOfDay = (time: string) => fmtTimeOfDay(time, workspace.timeFormat);
const numeric = (format: string) => format === "dmy" || format === "mdy" || format === "iso";

export function fmtDate(d: Date, format = dateFormat) {
  return `${DAYS[d.getDay()]} ${fmtDayMonth(d, format)}`;
}

// The date with its year: "Tue 4 Nov 2026". The numeric formats already
// carry the year.
export function fmtFullDate(d: Date, format = dateFormat) {
  return numeric(format) ? fmtDate(d, format) : `${fmtDate(d, format)} ${d.getFullYear()}`;
}

// A span of time, "14:00 – 15:00" or "2:00 pm – 3:00 pm".
export function fmtTimeSpan(from: string | null | undefined, to: string | null | undefined, timeFormat?: string, tz?: string) {
  return [fmtTime(from, timeFormat, tz), fmtTime(to, timeFormat, tz)].filter(Boolean).join(" – ");
}

// A span of dates, "21 – 27 Dec" or "30 Nov – 6 Dec", with the month once when
// both days are in it. `year` says when the last date has its year. The
// numeric formats write both dates in full.
function fmtDateSpan(a: Date, b: Date, year: boolean, format: string) {
  const monthFirst = format === "month_day";
  const once = !numeric(format) && a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear();
  const from = once && !monthFirst ? a.getDate() : fmtDayMonth(a, format);
  const to = once && monthFirst ? b.getDate() : fmtDayMonth(b, format);
  return `${from} – ${to}${year && !numeric(format) ? ` ${b.getFullYear()}` : ""}`;
}

// Always with the year: "2 – 8 Nov 2026".
export const fmtRange = (a: Date, b: Date, format = dateFormat) => fmtDateSpan(a, b, true, format);

// Without the year, for a narrow header. Numeric formats fall back to month
// names, which fit, in the same order.
export const fmtShortRange = (a: Date, b: Date, format = dateFormat) => fmtDateSpan(a, b, false, format === "month_day" || format === "mdy" ? "month_day" : "day_month");

// With the year when it isn't this year's.
export function fmtSpan(a: Date, b: Date, todayYmd: string = workspaceToday(), format = dateFormat) {
  const thisYear = Number(todayYmd.slice(0, 4));
  if (a.getFullYear() !== b.getFullYear() && a.getFullYear() !== thisYear) return `${fmtDayLabel(a, todayYmd, format)} – ${fmtDayLabel(b, todayYmd, format)}`;
  return fmtDateSpan(a, b, b.getFullYear() !== thisYear, format);
}

export function fmtMonth(d: Date) {
  return MONTHS[d.getMonth()];
}

export function fmtWeekday(d: Date) {
  return DAYS[d.getDay()];
}

// "2 Nov", "Nov 2", or a numeric date with its year.
export function fmtDayMonth(d: Date, format = dateFormat) {
  switch (format) {
    case "month_day": return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
    case "dmy": return `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}`;
    case "mdy": return `${two(d.getMonth() + 1)}/${two(d.getDate())}/${d.getFullYear()}`;
    case "iso": return isoDate(d);
    default: return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  }
}

// The one label for a task's day: "Today", "Tomorrow", "Yesterday", the
// weekday and date within six days ("Wed 16"), then "Sat 12 Dec", with the
// year when it isn't this year. `todayYmd` is the workspace's date from the
// server, which can differ from the machine's.
export function dayLabel(ymd: string, todayYmd: string = workspaceToday(), format = dateFormat) {
  const [y, m, d] = ymd.split("-").map(Number);
  const [ty, tm, td] = todayYmd.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const days = Math.round((date.getTime() - new Date(ty, tm - 1, td).getTime()) / 86400000);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  if (Math.abs(days) <= 6) return `${DAYS[date.getDay()]} ${d}`;
  return y === ty ? fmtDate(date, format) : fmtFullDate(date, format);
}

// dayLabel for the middle of a phrase: "due today", "due Wed 16".
export function fmtDay(ymd: string, todayYmd: string = workspaceToday(), format = dateFormat) {
  const label = dayLabel(ymd, todayYmd, format);
  return /^(Today|Tomorrow|Yesterday)$/.test(label) ? label.toLowerCase() : label;
}

// A day in running text, such as a link to a daily note: "14 Dec", with the
// year when it isn't this year's. The numeric formats always carry it.
export function fmtDayLabel(d: Date, todayYmd: string = workspaceToday(), format = dateFormat) {
  const day = fmtDayMonth(d, format);
  return numeric(format) || d.getFullYear() === Number(todayYmd.slice(0, 4)) ? day : `${day} ${d.getFullYear()}`;
}

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

// The day a daily note's title names, or null for any other title.
export function titleDay(title: string): Date | null {
  const m = ISO_DAY.exec(title.trim());
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
}

// A note's title as rows show it. A daily note keeps its ISO title and
// reads as that day, as a link to it does; no title reads "Untitled".
export function noteTitle(page: { title?: string | null } | null | undefined) {
  const title = page?.title;
  const day = title ? titleDay(title) : null;
  return day ? fmtDayLabel(day) : title || "Untitled";
}

// A change's summary with each daily note it quotes named as rows show it. A
// day inside a longer title stays: “Backup 2026-12-18”.
export const quotedDays = (summary: string) => summary.replace(/“(\d{4}-\d{2}-\d{2})”/g, (_all, title: string) => `“${noteTitle({ title })}”`);

// When a note's content last changed; a page from before edited_at existed
// has only updated_at.
export const editedAt = (page: { edited_at?: string; updated_at?: string }) => page.edited_at ?? page.updated_at;

// Read by fmtRelative, so a relative time shown in a reactive scope
// redraws as the minutes pass. The timer starts with the first such read.
const [clock, setClock] = createSignal(0);
let ticking = false;
function trackClock() {
  if (!getListener()) return;
  if (!ticking) {
    ticking = true;
    setInterval(() => setClock((n) => n + 1), 30_000);
  }
  clock();
}

// The time now, which redraws a reactive scope as the minutes pass.
export function clockNow() {
  trackClock();
  return Date.now();
}

// "5 min ago"; `short` gives "5m ago", `long` "5 minutes ago" for screen readers.
export function fmtRelative(iso: string | null | undefined, form: "short" | "medium" | "long" = "medium") {
  trackClock();
  const d = parseTime(iso);
  if (!d) return "";
  const ago = (n: number, short: string, medium: string, word: string) =>
    form === "short" ? `${n}${short} ago` : form === "long" ? `${n} ${word}${n === 1 ? "" : "s"} ago` : `${n} ${medium} ago`;
  const minutes = Math.round((Date.now() - d.getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return ago(minutes, "m", "min", "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return ago(hours, "h", "h", "hour");
  return fmtDate(workspaceDate(iso!));
}

export function isoDate(d: Date) {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

// Midnight of a YYYY-MM-DD in the device's clock.
export function localDay(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function parseTime(value: unknown): Date | null {
  if (!value || typeof value !== "string") return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function two(n: number) {
  return String(n).padStart(2, "0");
}

// A title can hold a record's name in quotes.
export const quoteTitle = (title: string) => `“${title.replaceAll("“", "‘").replaceAll("”", "’")}”`;

// The text, or its start and an ellipsis when it is over `most` characters.
export function cutLabel(text: string, most: number) {
  const chars = [...text];
  return chars.length <= most ? text : `${chars.slice(0, most - 1).join("").trimEnd()}…`;
}
