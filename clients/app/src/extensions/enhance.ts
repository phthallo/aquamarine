// The app's side of what frame.js adds to an extension's cleaned HTML: the
// icons and page titles drawn in before the HTML goes to the frame, and
// the suggestions its pickers ask for. The frame never reads the store.
import type { Store } from "../store";
import { drawIcons, iconElement } from "./icons";
import { hostFor } from "./hosts";
import { fmtDate, fmtDay, fmtDayLabel, fmtDayMonth, fmtFullDate, fmtTime, isoDate, noteTitle } from "../format";
import { parseCoreRef, type Backlink, type Pill } from "../links";
import { coreSuggestions, linkPill, linkWords, linkedFrom, shortList } from "../link_search";
import { linkIcon } from "../screens/link_kind";
import { tagName } from "../collection_keys";
import { markSummary, writerName, type MarksPage } from "../editor/marks";
import "../styles/later/extension.css";

export const PAGE_ID = /^[\w-]+$/;
const RECORD_REF = /^([a-z0-9][a-z0-9-]{1,63})\/([\w-]{1,64})$/;
const SUGGESTIONS = 8;

// `icon` names the record's icon; a frame gets it drawn, as `svg`.
export interface Suggestion { value: string; label: string; icon?: string | null | undefined; svg?: string }

const TAG_USES_MS = 30_000;
const tagUses = new WeakMap<Store, { at: number; names: Promise<string[]> }>();

// Every tag in the workspace, most used first: the store holds only those
// on pages and tasks, so events' and records' come from the server.
function knownTags(store: Store): Promise<string[]> {
  let hit = tagUses.get(store);
  if (!hit || Date.now() - hit.at > TAG_USES_MS) {
    const names = store.api.tagUses()
      .then((all) => all.sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name)).map((t) => t.name))
      .catch(() => [] as string[]);
    hit = { at: Date.now(), names };
    tagUses.set(store, hit);
  }
  const counts = new Map<string, number>();
  for (const page of store.pageList) for (const tag of page.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1);
  for (const task of store.tasks.values()) for (const tag of task.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1);
  const local = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name);
  return hit.names.then((all) => [...new Set([...local, ...all])]);
}

// Records to link, as "<extension>/<id>" with the label a note's link would
// show: those of every extension that lets notes refer to them, then notes,
// tasks and events. `kinds` limits them to those, named as `x-ref` names them.
export async function recordSuggestions(store: Store, text: string, exclude: string[], kinds?: string[]): Promise<Suggestion[]> {
  const host = hostFor(store);
  const found = await Promise.all((host?.references() ?? []).filter((claim) => !kinds || kinds.includes(`${claim.extensionId}/${claim.collection}`)).map(async (claim) => {
    const rows = await host!.findReferences(claim, text).catch(() => []);
    return rows.map((r) => ({ value: `${claim.extensionId}/${r.id}`, label: claim.icon ? r.title : `${claim.prefix}${r.title}`, icon: claim.icon }));
  }));
  return [...found.flat(), ...coreSuggestions(store, text, exclude, kinds)].filter((s) => !exclude.includes(s.value)).slice(0, SUGGESTIONS);
}

// A suggestion as a frame takes it: the frame cannot draw the app's icons.
function forFrame(s: Suggestion): Suggestion {
  const svg = iconElement(s.icon ?? null, 12)?.innerHTML;
  return svg ? { value: s.value, label: s.label, svg } : { value: s.value, label: s.label };
}

// What a ui.notePicker, ui.tagPicker or ui.recordPicker box offers for the typed text.
export function suggestions(store: Store, kind: string, text: string, exclude: string[], kinds?: string[]): Suggestion[] | Promise<Suggestion[]> {
  if (kind === "record") return recordSuggestions(store, text, exclude, kinds).then((found) => found.map(forFrame));
  const needle = text.trim().replace(/^#/, "").toLowerCase();
  if (kind === "note") {
    return store.pageList
      .filter((p) => !needle || (p.title || "").toLowerCase().includes(needle) || noteTitle(p).toLowerCase().includes(needle))
      .slice(0, SUGGESTIONS)
      .map((p) => ({ value: p.id, label: noteTitle(p) }));
  }
  if (kind === "folder") {
    return [...store.pages.values()]
      .filter((p) => p.kind === "folder" && !p.archived_at && (!needle || (p.title || "").toLowerCase().includes(needle)))
      .sort((a, b) => (a.title || "").localeCompare(b.title || "", undefined, { sensitivity: "base" }))
      .slice(0, SUGGESTIONS)
      .map((p) => ({ value: p.id, label: p.title || "Untitled" }));
  }
  if (kind === "tags") {
    return knownTags(store).then((names) => names
      .filter((t) => !exclude.includes(t) && (!needle || t.toLowerCase().includes(needle)))
      .slice(0, SUGGESTIONS)
      .map((t) => ({ value: t, label: t })));
  }
  return [];
}

const escapeText = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// A note opens through the frame's note links; anything else as a record.
function backlinkItem(store: Store, link: Backlink, noteAction: { action: string; label: string } | null) {
  const note = link.kind === "note" ? parseCoreRef(link.ref) : null;
  const target = note ? `class="ext-note" data-note="${escapeText(note.id)}"` : `class="ext-ref" data-ref="${escapeText(link.ref)}"`;
  const name = linkWords(link);
  const kind = name && `<span class="ext-link-kind">${linkIcon(link)}${name}</span>`;
  let action = "";
  if (note && noteAction) {
    const page = store.pages.get(note.id);
    const edited = page?.edited_at || page?.updated_at;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(page?.date || "") ? page!.date! : edited ? isoDate(new Date(edited)) : "";
    const value = JSON.stringify({ title: link.label, date });
    action = `<button type="button" class="ext-link" data-action="${escapeText(noteAction.action)}" data-value="${escapeText(value)}">${escapeText(noteAction.label)}</button>`;
  }
  return `<li><button type="button" ${target}>${escapeText(link.label)}</button>${kind}${action}</li>`;
}

// Fills in what only the app can read for an extension's view: the notes
// that mention a record. The extension never sees what goes in.
export async function fillHostParts(html: string, store: Store | null, extensionId: string) {
  const host = store && hostFor(store);
  if (!host || !/data-mentions|data-history|data-marks|data-image|data-ref|data-picker="records"|\uE000/.test(html)) return html;
  const root = document.createElement("div");
  root.innerHTML = html;
  // Another extension's record is named here and in the picker's chips, never
  // to the extension showing it, which keeps only "<extension>/<id>".
  const pills = new Map<string, Promise<Pill | null>>();
  const pillOf = (ref: string) => {
    if (!pills.has(ref)) pills.set(ref, RECORD_REF.test(ref) ? linkPill(store!, ref).catch(() => null) : Promise.resolve(null));
    return pills.get(ref)!;
  };
  // A form field's text comes back to the extension with its next action.
  const FIELD = "textarea, select, option, datalist";
  const parts = (selector: string) => [...root.querySelectorAll<HTMLElement>(selector)].filter((el) => !el.closest(FIELD));
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const text = texts.currentNode as Text;
    if (text.data.includes("\uE000") && !text.parentElement?.closest(FIELD)) text.data = host.withNames(text.data);
  }
  await Promise.all(parts("[data-ref]").map(async (el) => {
    const pill = await pillOf(el.dataset.ref || "");
    const icon = pill && iconElement(pill.icon);
    if (icon) el.replaceChildren(icon, pill!.text);
    else el.textContent = pill?.text || "Unavailable";
    el.classList.toggle("unavailable", !pill);
  }));
  await Promise.all([...root.querySelectorAll<HTMLInputElement>("input[data-picker=records]")].map(async (input) => {
    const refs = input.value.split(",").map((r) => r.trim()).filter((r) => RECORD_REF.test(r));
    const chosen = await Promise.all(refs.map(async (ref) => {
      const pill = await pillOf(ref);
      return forFrame({ value: ref, label: pill?.text || "Unavailable", icon: pill?.icon });
    }));
    input.value = refs.join(",");
    input.dataset.chosen = JSON.stringify(chosen);
  }));
  await Promise.all(parts("[data-image]").map(async (el) => {
    const size = Math.min(512, Number(el.dataset.imageSize) || 0);
    const url = await host.image(extensionId, el.dataset.image || "", size > 0 ? size : undefined).catch(() => null);
    if (url) el.innerHTML = `<img src="${escapeText(url)}" alt="${escapeText(el.dataset.alt || "")}">`;
    else el.remove();
  }));
  await Promise.all(parts("[data-mentions]").map(async (el) => {
    const recordId = el.dataset.mentions || "";
    const linked = PAGE_ID.test(recordId) ? await linkedFrom(store!, `${extensionId}/${recordId}`) : { links: [], more: 0 };
    const { links, more } = shortList(linked ?? { links: [], more: 0 });
    if (!linked) el.innerHTML = `<p class="ext-empty">Links are not available right now.</p>`;
    else if (!links.length) el.innerHTML = `<p class="ext-empty">${escapeText(el.dataset.empty || "")}</p>`;
    else {
      const noteAction = el.dataset.noteAction ? { action: el.dataset.noteAction, label: el.dataset.noteActionLabel || "" } : null;
      el.innerHTML = `<ul class="ext-mention-list">${links.map((link) => backlinkItem(store!, link, noteAction)).join("")}${more ? `<li class="ext-link-kind">${more} more</li>` : ""}</ul>`;
    }
  }));
  // After the record pills, which would name this link. A record that
  // isn't the extension's own gets no button.
  await Promise.all(parts("[data-history]").map(async (el) => {
    const recordId = el.dataset.history || "";
    if (!(await host.ownsRecord(extensionId, recordId))) return el.remove();
    el.outerHTML = `<button type="button" class="ext-ref ext-history" data-ref="${HISTORY_REF}${escapeText(recordId)}">${escapeText(el.textContent || "History")}</button>`;
  }));
  // Only what the list shows: never a note's text before a change, nor a
  // change's arguments.
  const formats = { date: store.pref("date_format") || "day_month", time: store.pref("time_format") || "24h" };
  await Promise.all(parts("[data-marks]").map(async (el) => {
    const recordId = el.dataset.marks || "";
    const kind = host.marksKind(extensionId, recordId, el.dataset.marksKind);
    if (!kind) return el.remove();
    const shown = await store.api.get<MarksPage>(`/records/${kind}/${encodeURIComponent(recordId)}/marks`).catch(() => null);
    if (!shown) return el.remove();
    if (!shown.marks.length) {
      el.innerHTML = el.dataset.empty ? `<p class="ext-empty">${escapeText(el.dataset.empty)}</p>` : "";
      return;
    }
    el.innerHTML = `<ul class="ext-mention-list">${shown.marks.map((mark) => {
      const at = timeText("time", mark.at, formats);
      const when = mark.kind === "change" ? "Saved" : "Waiting";
      return `<li><strong>${escapeText(writerName(mark))}</strong> ${escapeText(markSummary(mark))}<span class="ext-link-kind">${when}${at ? ` <time datetime="${escapeText(mark.at)}" title="${escapeText(at.full)}">${escapeText(at.text)}</time>` : ""}</span></li>`;
    }).join("")}</ul>`;
  }));
  return root.innerHTML;
}

// The `data-ref` a `ui.history` button sends, which the view opens as the
// record's History once it has checked the record is the extension's.
export const HISTORY_REF = "aquamarine/history-";

// A `ui.date` in the person's date and time formats. A day with no year
// keeps month names in the numeric formats, as fmtShortRange does. `weekday`
// is "near" for a due date ("Tue 5") and "date" for an age ("Tue 5 Jan").
function timeText(kind: string, value: string, formats: { date: string; time: string }, weekday?: string) {
  if (kind === "yearless") {
    const m = /^--(\d{2})-(\d{2})$/.exec(value);
    if (!m) return null;
    const monthFirst = formats.date === "month_day" || formats.date === "mdy";
    const text = fmtDayMonth(new Date(2000, +m[1] - 1, +m[2]), monthFirst ? "month_day" : "day_month");
    return { text, full: text };
  }
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const date = day ? new Date(+day[1], +day[2] - 1, +day[3]) : new Date(value);
  if (Number.isNaN(date.getTime()) || (kind === "day") !== !!day) return null;
  const time = kind === "time" ? ` ${fmtTime(value, formats.time)}` : "";
  // The device's day, as the extension's own are.
  const today = isoDate(new Date());
  const sameYear = date.getFullYear() === new Date().getFullYear();
  const text = weekday === "near" ? `${fmtDay(isoDate(date), today, formats.date)}${time}`
    : weekday === "date" ? (sameYear ? fmtDate : fmtFullDate)(date, formats.date)
    : `${fmtDayLabel(date, today, formats.date)}${time}`;
  return { text, full: `${fmtFullDate(date, formats.date)}${time}` };
}

// Cleaned HTML with the named icons drawn in and each note picker's
// starting page title, as the frame should show it.
export function prepareHtml(html: string, store: Store | null) {
  const root = document.createElement("div");
  root.innerHTML = html;
  drawIcons(root);
  root.querySelectorAll<HTMLInputElement>("input[data-picker=note]").forEach((input) => {
    input.removeAttribute("data-label");
    if (store && PAGE_ID.test(input.value)) input.dataset.label = noteTitle(store.pages.get(input.value));
  });
  // A folder that is gone or archived leaves the box empty.
  root.querySelectorAll<HTMLInputElement>("input[data-picker=folder]").forEach((input) => {
    input.removeAttribute("data-label");
    const folder = store?.pages.get(input.value);
    if (folder?.kind === "folder" && !folder.archived_at) input.dataset.label = folder.title || "Untitled";
  });
  const formats = { date: store?.pref("date_format") || "day_month", time: store?.pref("time_format") || "24h" };
  root.querySelectorAll<HTMLElement>("time.ext-time[data-date]").forEach((el) => {
    const shown = timeText(el.dataset.date || "", el.getAttribute("datetime") || "", formats, el.dataset.weekday);
    if (!shown) return;
    el.title = shown.full;
    if (!el.hasAttribute("data-relative")) el.textContent = shown.text;
  });
  const colors = store?.tagColors ?? {};
  root.querySelectorAll<HTMLElement>("[data-tag]").forEach((chip) => {
    const color = colors[tagName(chip.dataset.tag || "")];
    if (color) chip.classList.add("tinted", `c-${color}`);
  });
  root.querySelectorAll<HTMLInputElement>("input[data-picker=tags]").forEach((input) => {
    input.dataset.colors = JSON.stringify(colors);
  });
  if (!store?.aiEnabled) root.querySelectorAll("[data-ask]").forEach((el) => el.remove());
  return root.innerHTML;
}
