// Times converted between places ("3pm sydney in london"), worked out with
// the time zones the device's Intl knows. Places are the cities in zone
// names ("Australia/Perth" is "perth") and a few cities that name none.

import { fmtTime, workspaceTimeOfDay } from "../format";

const ALIASES: Record<string, string> = {
  utc: "UTC", gmt: "UTC",
  "san francisco": "America/Los_Angeles", seattle: "America/Los_Angeles",
  boston: "America/New_York", washington: "America/New_York", miami: "America/New_York",
  beijing: "Asia/Shanghai", delhi: "Asia/Kolkata", mumbai: "Asia/Kolkata", bangalore: "Asia/Kolkata",
  wellington: "Pacific/Auckland", canberra: "Australia/Sydney"
};

let cities: Map<string, string> | null = null;

function cityZones() {
  if (cities) return cities;
  cities = new Map();
  const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  for (const zone of zones) {
    const city = zone.split("/").pop()!.replaceAll("_", " ").toLowerCase();
    if (zone.includes("/") && !cities.has(city)) cities.set(city, zone);
  }
  return cities;
}

export function zoneOf(place: string): string | null {
  const key = place.trim().toLowerCase().replace(/\s+/g, " ");
  return ALIASES[key] ?? cityZones().get(key) ?? null;
}

// How far a zone's clock is ahead of UTC at an instant, in milliseconds.
function offset(zone: string, at: number) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(at);
  const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute")) - Math.floor(at / 60000) * 60000;
}

function localDay(zone: string, at: number) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

// "3pm sydney in london", "9:30am in new york" (from the device's zone):
// the time there on `today`, with its weekday when the day differs.
const CONVERSION = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?\s+(?:(.+?)\s+)?(?:in|to)\s+(.+)$/i;

export function convertsTime(line: string, today: string) {
  return convertTime(line, today, "en") !== null;
}

export function convertTime(expr: string, today: string, tag: string): string | null {
  const m = expr.match(CONVERSION);
  if (!m || (!m[2] && !m[3])) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  const half = m[3]?.toLowerCase()[0];
  if (half ? hour < 1 || hour > 12 : hour > 23) return null;
  if (minute > 59) return null;
  if (half === "p" && hour < 12) hour += 12;
  if (half === "a" && hour === 12) hour = 0;
  const from = m[4] ? zoneOf(m[4]) : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const to = zoneOf(m[5]);
  if (!from || !to) return null;
  const [y, mo, d] = today.split("-").map(Number);
  const wall = Date.UTC(y, mo - 1, d, hour, minute);
  let at = wall - offset(from, wall);
  at = wall - offset(from, at);
  try {
    const time = workspaceTimeOfDay(fmtTime(new Date(at).toISOString(), "24h", to));
    if (localDay(to, at) === localDay(from, at)) return time;
    return `${time} ${new Intl.DateTimeFormat(tag, { timeZone: to, weekday: "short" }).format(at)}`;
  } catch {
    return null;
  }
}
