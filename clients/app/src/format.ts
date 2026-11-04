// Time and duration formatting, following the workspace's time format.
export function fmtTime(at: string | null | undefined, timeFormat?: string) {
  const d = parseTime(at);
  if (!d) return "";
  if (timeFormat === "12h") {
    const hour = d.getHours() % 12 || 12;
    return `${hour}:${two(d.getMinutes())} ${d.getHours() < 12 ? "am" : "pm"}`;
  }
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

export function fmtMinutes(minutes: number | null | undefined) {
  if (!minutes) return "";
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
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

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function fmtDate(d: Date) {
  return `${DAYS[d.getDay()]} ${fmtDayMonth(d)}`;
}

export function fmtWeekday(d: Date) {
  return DAYS[d.getDay()];
}

// "2 Nov"
export function fmtDayMonth(d: Date) {
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

// "2026-11-01" -> "1 Nov"; today and tomorrow are named. `todayYmd` is the
// workspace's date from the server, which can differ from the machine's.
export function fmtDay(ymd: string, todayYmd: string = isoDate(new Date())) {
  const [y, m, d] = ymd.split("-").map(Number);
  const [ty, tm, td] = todayYmd.split("-").map(Number);
  const days = Math.round((new Date(y, m - 1, d).getTime() - new Date(ty, tm - 1, td).getTime()) / 86400000);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return `${d} ${MONTHS[m - 1]}`;
}

export function fmtRelative(iso: string | null | undefined) {
  const d = parseTime(iso);
  if (!d) return "";
  const minutes = Math.round((Date.now() - d.getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return fmtDate(d);
}

export function isoDate(d: Date) {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export function parseTime(value: unknown): Date | null {
  if (!value || typeof value !== "string") return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function two(n: number) {
  return String(n).padStart(2, "0");
}
