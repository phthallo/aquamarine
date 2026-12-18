// The starter sets of onboarding.rs `STARTER_SETS`, read the same way:
// days count from today, and `weekday` with `week` names a day of this
// week (0) or a later one, weeks starting on Monday. The demo reads them in
// the browser's own zone.
import hackathon from "./starter/hackathon.json";
import coursework from "./starter/coursework.json";

export interface StarterAt { day: number; time: string }

export interface StarterSet {
  version: number;
  id: string;
  name: string;
  projects: string[];
  folders: { title: string; icon?: string | null }[];
  notes: { title: string; icon?: string | null; folder?: string | null; kind?: string | null; body?: string; canvas?: unknown }[];
  daily: { day: number; body: string }[];
  tasks: { title: string; minutes?: number | null; project?: string | null; due?: number | null; scheduled?: StarterAt | null; note?: string | null; done?: boolean }[];
  events: { title: string; day?: number; weekday?: string; week?: number; start: string; end: string; location?: string | null }[];
}

export const STARTER_SETS: Record<string, StarterSet> = { hackathon, coursework } as unknown as Record<string, StarterSet>;
export type SetName = "hackathon" | "coursework";
export const SET_NAMES: SetName[] = ["hackathon", "coursework"];

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

// YYYY-MM-DD of a local date.
export function ymd(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function addDays(today: Date, days: number) {
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() + days);
}

// The day an event names, or null for a weekday that isn't one.
export function eventDay(today: Date, event: { day?: number; weekday?: string; week?: number }): Date | null {
  if (event.day != null) return addDays(today, event.day);
  const weekday = WEEKDAYS.indexOf((event.weekday || "").toLowerCase());
  if (weekday < 0) return null;
  const sinceMonday = (today.getDay() + 6) % 7;
  return addDays(today, -sinceMonday + 7 * (event.week ?? 0) + weekday);
}

// A local wall-clock time on `day` as an ISO instant.
export function at(day: Date, time: string) {
  const [h, m] = time.split(":").map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m).toISOString();
}

// A note's stored body: a canvas's JSON, or its Markdown.
export function noteBody(note: StarterSet["notes"][number]) {
  return note.canvas ? JSON.stringify(note.canvas) : note.body ?? "";
}
