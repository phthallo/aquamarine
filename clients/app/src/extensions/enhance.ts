// The app's side of what frame.js adds to an extension's cleaned HTML: the
// icons and page titles drawn in before the HTML goes to the frame, and
// the suggestions its pickers ask for. The frame never reads the store.
import type { Store } from "../store";
import { drawIcons } from "./icons";
import { hostFor } from "./host";

export const PAGE_ID = /^[\w-]+$/;
const SUGGESTIONS = 8;

export interface Suggestion { value: string; label: string }

function knownTags(store: Store) {
  const counts = new Map<string, number>();
  for (const page of store.pageList) for (const tag of page.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1);
  for (const task of store.tasks.values()) for (const tag of task.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name);
}

// What a ui.notePicker or ui.tagPicker box offers for the typed text.
export function suggestions(store: Store, kind: string, text: string, exclude: string[]): Suggestion[] {
  const needle = text.trim().replace(/^#/, "").toLowerCase();
  if (kind === "note") {
    return store.pageList
      .filter((p) => !needle || (p.title || "").toLowerCase().includes(needle))
      .slice(0, SUGGESTIONS)
      .map((p) => ({ value: p.id, label: p.title || "Untitled" }));
  }
  if (kind === "tags") {
    return knownTags(store)
      .filter((t) => !exclude.includes(t) && (!needle || t.toLowerCase().includes(needle)))
      .slice(0, SUGGESTIONS)
      .map((t) => ({ value: t, label: t }));
  }
  return [];
}

const escapeText = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Fills in what only the app can read for an extension's view: the notes
// that mention a record. The extension never sees what goes in.
export async function fillHostParts(html: string, store: Store | null, extensionId: string) {
  const host = store && hostFor(store);
  if (!host || !(html.includes("data-mentions") || html.includes("data-image"))) return html;
  const root = document.createElement("div");
  root.innerHTML = html;
  await Promise.all([...root.querySelectorAll<HTMLElement>("[data-image]")].map(async (el) => {
    const size = Math.min(512, Number(el.dataset.imageSize) || 0);
    const url = await host.image(extensionId, el.dataset.image || "", size > 0 ? size : undefined).catch(() => null);
    if (url) el.innerHTML = `<img src="${escapeText(url)}" alt="${escapeText(el.dataset.alt || "")}">`;
    else el.remove();
  }));
  await Promise.all([...root.querySelectorAll<HTMLElement>("[data-mentions]")].map(async (el) => {
    const recordId = el.dataset.mentions || "";
    const pages = PAGE_ID.test(recordId) ? await host.mentioning(extensionId, recordId).catch(() => null) : [];
    if (pages == null) el.innerHTML = `<p class="ext-empty">Mentions are not available right now.</p>`;
    else if (!pages.length) el.innerHTML = `<p class="ext-empty">${escapeText(el.dataset.empty || "")}</p>`;
    else el.innerHTML = `<ul class="ext-mention-list">${pages.map((p) => `<li><button type="button" class="ext-note" data-note="${escapeText(p.id)}">${escapeText(p.title || "Untitled")}</button></li>`).join("")}</ul>`;
  }));
  return root.innerHTML;
}

// Cleaned HTML with the named icons drawn in and each note picker's
// starting page title, as the frame should show it.
export function prepareHtml(html: string, store: Store | null) {
  const root = document.createElement("div");
  root.innerHTML = html;
  drawIcons(root);
  root.querySelectorAll<HTMLInputElement>("input[data-picker=note]").forEach((input) => {
    input.removeAttribute("data-label");
    if (store && PAGE_ID.test(input.value)) input.dataset.label = store.pages.get(input.value)?.title || "Untitled";
  });
  return root.innerHTML;
}
