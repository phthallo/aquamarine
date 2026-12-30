// The note that the chip "Meeting notes" of a calendar event makes
// (screens/calendar.tsx). It is made when the event is saved, so a cancelled
// form leaves nothing behind.
import manifest from "../../../community/meetings/manifest.json";
import { CORE, keysFor } from "./collection_keys";
import { fmtDayLabel, localDay } from "./format";
import { occurrenceDate } from "./recurrence";
import { isLocal, type Store } from "./store";
import { renderTemplate } from "./store/shared";
import type { CalendarEvent, Page } from "./types";

const [TEMPLATE] = manifest.blueprints[0]!.notes;
const TITLE_MAX = 200;

export interface MeetingNote {
  id: string;
  // The id for an occurrence that is saved as an event of its own.
  event: string;
  // `day`: the event's, YYYY-MM-DD.
  title: (event: string, day: string) => string;
  // `on`: the event that links it. The note isn't made when the server refuses
  // that link, so the event is written first.
  make: (event: string, day: string, on: string) => void;
}

// One id for one meeting on every device, so two that make its note at once
// make the same one. The event's `updated_at` is among `parts`: the server never
// takes the id of a deleted record again, and by then the event has changed.
async function idOf(store: Store, ...parts: string[]): Promise<string> {
  const text = new TextEncoder().encode([store.accountId, ...parts].join("\n"));
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", text)).slice(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

const live = (store: Store, id: string | null | undefined): Page | undefined => {
  const page = id ? store.pages.get(id) : undefined;
  return page?.archived_at ? undefined : page;
};

// `refs`: what the event links now. Throws while this device can't write notes.
export async function meetingNote(store: Store, event: CalendarEvent | undefined, refs: string[]): Promise<MeetingNote> {
  const problem = await store.writeBlocked("pages");
  if (problem) throw new Error(problem);
  // Encrypted notes can still be closed just after the app started. They are
  // opened first, or the member's own template and folder would be missed.
  const closed = [...store.pages.values()].filter((p) => !p.archived_at && (p.locked || p.title == null) && (p.template || (p.kind === "folder" && !p.parent_id)));
  await Promise.all(closed.map((p) => store.loadPage(p.id).catch(() => null)));
  const own = store.templates.find((p) => !p.archived_at && p.title?.trim().toLowerCase() === TEMPLATE!.title.toLowerCase());
  const template = own && (own.body == null ? await store.loadPage(own.id) : own);
  if (template && (template.locked || template.body == null)) throw new Error("This device can't read your Meeting template.");
  const keys = keysFor(store);
  await keys.ready();
  // A plain note must not name an encrypted event.
  const named = !keys.encrypted(CORE, "calendar_events") || keys.encrypted(CORE, "pages");
  const saved = event && !isLocal(event.id) ? event : null;
  const day = saved?.recurrence ? occurrenceDate(saved, store.timezone) : "";
  const parts = saved ? [saved.id, day, saved.updated_at ?? ""] : [crypto.randomUUID()];
  // An archived note keeps its id, so the next one for the event gets another.
  const wanted = await idOf(store, "note", ...parts, ...refs);
  const id = store.pages.get(wanted)?.archived_at ? crypto.randomUUID() : wanted;
  const folderId = await idOf(store, "folder", ...parts);

  const title = (name: string, day: string) => {
    const end = `, ${fmtDayLabel(localDay(day), store.today?.date)}`;
    return `${[...((named && name.trim()) || "Meeting")].slice(0, TITLE_MAX - end.length).join("")}${end}`;
  };
  const folder = () => live(store, template?.parent_id)
    ?? store.topFolder(TEMPLATE!.folder)
    ?? live(store, folderId)
    ?? store.createPage(TEMPLATE!.folder, "", null, "folder", store.pages.has(folderId) ? crypto.randomUUID() : folderId);
  return {
    id,
    event: await idOf(store, "event", ...parts),
    title,
    make(name, day, on) {
      // Another device made it since.
      if (store.pages.has(id)) return;
      const called = title(name, day);
      store.createPage(called, renderTemplate(template?.body ?? TEMPLATE!.body, called, day), folder().id, "page", id, false, [on]);
      const tags = template?.tags ?? [];
      if (template?.icon || tags.length) store.updatePage(id, { ...(template?.icon && { icon: template.icon }), ...(tags.length && { tag_names: tags.join(",") }) });
    }
  };
}
