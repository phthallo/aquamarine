// What an extension's view shows of the AI's waiting changes to its records,
// in the places its HTML marks with `ui.suggestions`. The app reads and words
// each change here and frame_suggest.js draws it, so the extension's code
// never sees one.
import type { Store } from "../store";
import type { AiAction } from "../types";
import { acceptVerb, countVerbs } from "../ai_session";
import { fmtDate, fmtDayLabel, fmtFullDate, isoDate, localDay } from "../format";
import { linkPill } from "../link_search";
import { heldReason } from "~/ui/proposal-item";
import type { StoredRecord } from "../collection_keys";
import { hostFor } from "./hosts";
import { iconElement } from "./icons";

type Data = Record<string, unknown>;

// `ui.suggestions`' options: the record whose page it is, the field that
// names it, and the fields a row shows. `at`: the path of the tab with the
// entries, for a page that doesn't list them. `grouped`: the slot holds them.
export interface Slot { collection: string; record: string; owner: string; kind?: string; date?: string; time?: string; text?: string; refs?: string; at?: string; grouped: boolean }

export type RowMode = "new" | "change" | "delete" | "done" | "deleted";
// `was`: what a correction replaces, "" when the entry had nothing there.
export interface Part { text: string; was?: string; title?: string }
export interface Row {
  id: string;
  mode: RowMode;
  // The entry the row stands in for, when the page shows it.
  entry: string | null;
  group: string;
  heading: string;
  date: string;
  kind: Part;
  meta: Part[];
  text: Part;
  links: { ref: string; text: string; svg: string | null; gone: boolean }[];
  linksWas?: string;
  // Why the last press left it waiting, or why a workflow's change waits.
  note: string | null;
  accept: string | null;
  // Said in the heading when no line above the list says it.
  tag: string | null;
  // The entry in words, for the row's label.
  named: string;
  label: string;
}
export interface FrameSlot { slot: number; at: string | null; items: Row[]; ids: string[]; label: string; accept: string }

const FIELD = /^[a-z][a-z0-9_]{0,40}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PAGE = 500;
const ACTIONS = new Set(["create", "update", "delete"]);

const text = (v: unknown) => (typeof v === "string" ? v : "");
const list = (v: unknown) => (Array.isArray(v) ? v : v == null ? [] : [v]).filter((x): x is string => typeof x === "string" && x !== "");

// The slots of a cleaned view, in the order they are on the page. One with
// options the app can't read keeps its place and shows nothing.
export function slotsOf(html: string): (Slot | null)[] {
  if (!html.includes("data-suggestions")) return [];
  const root = document.createElement("template");
  root.innerHTML = html;
  return [...root.content.querySelectorAll<HTMLElement>("[data-suggestions]")].map((el) => {
    let o: Data;
    try { o = JSON.parse(el.dataset.suggestions || "") as Data; } catch { return null; }
    if (!o || !text(o.collection) || !text(o.record) || !FIELD.test(text(o.owner))) return null;
    const slot: Slot = { collection: text(o.collection), record: text(o.record), owner: text(o.owner), grouped: !!el.querySelector("[data-group]") };
    for (const key of ["kind", "date", "time", "text", "refs"] as const) if (FIELD.test(text(o[key]))) slot[key] = text(o[key]);
    if (text(o.at)) slot.at = text(o.at);
    return slot;
  });
}

// The rows of each slot. `seen` keeps the waiting rows this view has shown,
// by record and change: an accepted change stays on a page without the
// entries only if it was accepted there, and an accepted deletion has no
// record left to describe it. `refused`: why the last press on several of
// them left some waiting, by change.
export async function suggestedRows(store: Store, extensionId: string, slots: (Slot | null)[], seen: Map<string, Row>, refused: Map<string, string>): Promise<FrameSlot[]> {
  const host = hostFor(store);
  const manifest = host?.installed.get(extensionId)?.manifest;
  if (!host || !manifest) return [];
  const tools = new Map(manifest.tools.filter((t) => ACTIONS.has(t.action)).map((t) => [`${manifest.id.replace(/-/g, "_")}_${t.name}`, t]));
  // The device's day, which the extension groups its entries by.
  const today = isoDate(new Date());

  const out = await Promise.all(slots.map(async (slot, n): Promise<FrameSlot | null> => {
    if (!slot) return null;
    const here = (a: AiAction) => tools.get(a.tool)?.collection === slot.collection;
    const before = (a: AiAction) => seen.get(`${slot.record}/${a.id}`);
    const waiting = store.ai.proposals.filter(here);
    // One row per saved entry, for its newest change: the server refuses to
    // undo an older one before it.
    const newest = new Map<string, AiAction>();
    for (const a of store.ai.undoable.filter((a) => here(a) && (before(a) || slot.grouped))) {
      const entry = (tools.get(a.tool)!.action === "create" ? a.created_id || a.result?.id : text(a.arguments.id)) || a.id;
      const other = newest.get(entry);
      if (!other || appliedAt(a) >= appliedAt(other)) newest.set(entry, a);
    }
    const settled = [...newest.values()];
    const actions = [...waiting, ...settled];
    if (!actions.length) return null;
    const property = (field: string | undefined) => {
      const properties = manifest.collections[slot.collection]?.schema.properties as Record<string, Data> | undefined;
      return (field && properties?.[field]) || {};
    };
    const labels = (property(slot.kind)["x-labels"] ?? {}) as Record<string, string>;
    const nouns = (property(slot.kind)["x-nouns"] ?? {}) as Record<string, string>;

    // Read only when a change names a record that is already saved.
    let records: Promise<Map<string, Data>> | null = null;
    const saved = () => (records ??= (async () => {
      const found = new Map<string, Data>();
      const filter = { [slot.owner]: property(slot.owner).type === "array" ? [slot.record] : slot.record };
      for (let offset = 0; ; offset += PAGE) {
        const page: StoredRecord[] = await host.collectionRecords(extensionId, slot.collection, { filter, limit: PAGE, offset });
        // One this device can't decrypt has no data.
        for (const r of page) if (r.data) found.set(r.id, r.data);
        if (page.length < PAGE) return found;
      }
    })());

    const verbs = new Map<string, string>();
    const rowOf = async (a: AiAction): Promise<Row | null> => {
      const kindOf = tools.get(a.tool)!.action;
      const open = a.status === "proposed";
      const { id: target, ...fields } = a.arguments;
      let data: Data;
      // The saved entry that a waiting correction changes.
      let old: Data | null = null;
      let entry: string | null;
      if (kindOf === "create") {
        data = fields;
        entry = open ? null : a.created_id || a.result?.id || null;
        if (!list(data[slot.owner]).includes(slot.record)) return null;
        // The entry as it stands: it can have been edited since.
        const now = entry ? (await saved().catch(() => null))?.get(entry) : undefined;
        if (now) data = now;
      } else {
        entry = text(target);
        const now = (await saved().catch(() => null))?.get(entry);
        if (!now) {
          const shown = before(a);
          return !open && kindOf === "delete" && shown ? { ...shown, mode: "deleted", accept: null, note: null, tag: null, label: `Deleted: ${shown.named}` } : null;
        }
        if (open && kindOf === "update") old = now;
        data = old ? { ...now, ...fields } : now;
      }
      const mode: RowMode = !open ? (kindOf === "delete" ? "deleted" : "done") : kindOf === "create" ? "new" : kindOf === "update" ? "change" : "delete";
      const valueOf = (from: Data, field: string | undefined) => (field ? text(from[field]) : "");
      const dateOf = (from: Data) => (DAY.test(valueOf(from, slot.date)) ? valueOf(from, slot.date) : "");
      const kindIn = (from: Data) => labels[valueOf(from, slot.kind)] || valueOf(from, slot.kind).replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) || "Entry";
      const exactDay = (from: Data) => (dateOf(from) ? fmtDayLabel(localDay(dateOf(from)), today, store.pref("date_format") || "day_month") : "Undated");
      const at = (day: string, from: Data) => (valueOf(from, slot.time) ? `${day} at ${valueOf(from, slot.time)}` : day);
      const withOthers = async (from: Data) => {
        const others = await Promise.all(list(from[slot.owner]).filter((id) => id !== slot.record)
          .map((id) => linkPill(store, `${extensionId}/${id}`).catch(() => null)));
        const names = others.flatMap((p) => (p ? [p.text] : []));
        return names.length ? `with ${names.join(", ")}` : "";
      };
      const linksOf = (from: Data) => Promise.all((slot.refs ? list(from[slot.refs]) : []).map(async (ref) => {
        const pill = await linkPill(store, ref).catch(() => null);
        return { ref, text: pill?.text || "Unavailable", svg: iconElement(pill?.icon ?? null, 12)?.innerHTML ?? null, gone: !pill };
      }));
      const part = (now: string, was: string | null): Part => (was === null || was === now ? { text: now } : { text: now, was });

      const date = dateOf(data);
      const kind = kindIn(data);
      const day = exactDay(data);
      // As the page's own entries say it, unless the date is what the change is about.
      const when: Part = mode === "new" || !date ? { text: at(day, data) }
        : { text: at(relativeDay(date, today), data), title: fmtFullDate(localDay(date), store.pref("date_format") || "day_month") };
      const whenWas = old && at(exactDay(old), old);
      const others = part(await withOthers(data), old && await withOthers(old));
      const sameLinks = !old || !slot.refs || list(old[slot.refs]).join() === list(data[slot.refs]).join();
      const what = { new: "Suggested", change: "Suggested change", delete: "Suggested deletion", done: "Saved", deleted: "Deleted" }[mode];
      // What is still to come can't be logged yet.
      const verb = acceptVerb(a) === "Log" && date > today ? "Add" : acceptVerb(a);
      verbs.set(a.id, verb);
      return {
        id: a.id, mode, entry, date,
        kind: part(kind, old && kindIn(old)),
        group: !date ? "undated" : date > today ? "upcoming" : date.slice(0, 4),
        heading: !date ? "Undated" : date > today ? "Coming up" : date.slice(0, 4),
        meta: [whenWas !== null && whenWas !== at(day, data) ? { text: at(day, data), was: whenWas } : when, ...(others.text || others.was ? [others] : [])],
        text: part(valueOf(data, slot.text), old && valueOf(old, slot.text)),
        links: await linksOf(data),
        ...(sameLinks ? {} : { linksWas: (await linksOf(old!)).map((l) => l.text).join(", ") }),
        note: (open && refused.get(a.id)) || heldReason(a),
        accept: mode === "new" ? `${verb} ${nouns[valueOf(data, slot.kind)] || kind.toLowerCase()}` : mode === "change" ? "Save change" : mode === "delete" ? "Delete" : null,
        tag: null,
        named: `${kind}, ${day}`,
        label: `${what}: ${kind}, ${day}`
      };
    };

    const items = (await Promise.all(actions.map(rowOf))).filter((r): r is Row => r !== null);
    if (!items.length) return null;
    for (const r of items) if (r.accept) seen.set(`${slot.record}/${r.id}`, r);
    // As the timeline sorts: what is planned, soonest first, then the newest.
    const rank = (r: Row) => (r.group === "upcoming" ? 0 : r.group === "undated" ? 2 : 1);
    items.sort((a, b) => rank(a) - rank(b) || (a.group === "upcoming" ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)));
    const ids = items.filter((r) => r.accept).map((r) => r.id);
    if (slot.at && !ids.length) return null;
    if (ids.length === 1) for (const r of items) if (r.accept) r.tag = "Suggested";
    return {
      slot: n, at: slot.at ?? null, items: slot.at ? items.filter((r) => r.accept) : items, ids,
      label: slot.at ? `${ids.length} ${ids.length === 1 ? "suggestion" : "suggestions"}` : `${ids.length} suggested changes`,
      accept: countVerbs(ids.map((id) => verbs.get(id)!))
    };
  }));
  return out.filter((s): s is FrameSlot => s !== null);
}

const appliedAt = (a: AiAction) => Date.parse(a.applied_at ?? a.created_at) || 0;

// "Tue 5 Jan" or "in 3 days", worded as `ui.date`'s `relative` (ui.js) words the page's
// own entries. ui.js reaches the sandbox as text, so nothing here imports it.
function relativeDay(ymd: string, today: string) {
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const days = Math.round((Date.parse(ymd) - Date.parse(today)) / 86_400_000);
  if (days < 0) {
    const day = localDay(ymd);
    return ymd.slice(0, 4) === today.slice(0, 4) ? fmtDate(day) : fmtFullDate(day);
  }
  if (days < 7) return rtf.format(days, "day");
  if (days < 30) return rtf.format(Math.round(days / 7), "week");
  if (days < 365) return rtf.format(Math.round(days / 30), "month");
  return rtf.format(Math.round(days / 365), "year");
}
