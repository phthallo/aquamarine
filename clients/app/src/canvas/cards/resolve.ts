// What a card shows, worked out from its node alone: the page a file card
// stands for, the record a text card holds, and the node a drop makes.

import { projectTasks } from "../../project_tasks";
import type { Store } from "../../store";
import type { Page } from "../../types";
import { COARSE } from "../../ui/responsive";
import { pagePath } from "../../vault";
import type { CoreKind } from "../../links";
import { coreRef } from "../../link_search";
import { parseAnyRef, referenceMarkdown } from "../../references";
import { fileCanvasName, fileNoteTitle, nodeId, PAGE_FIELD, type FileNode, type TextNode } from "../model";

// The page a file card shows: the one its x_aquamarine_page names, else the
// note or canvas at its path, else one with the title the path names. Null
// when none is left, or the page is in the trash.
export function cardPage(pages: Map<string, Page>, node: FileNode): Page | null {
  const live = (p: Page | undefined) => (p && !p.archived_at ? p : null);
  const byId = typeof node[PAGE_FIELD] === "string" ? live(pages.get(node[PAGE_FIELD])) : null;
  if (byId) return byId;
  const all = [...pages.values()].filter((p) => !p.archived_at && (p.kind === "canvas" || !p.kind || p.kind === "page"));
  const atPath = all.find((p) => pagePath(p, pages) === node.file);
  if (atPath) return atPath;
  const title = fileNoteTitle(node.file);
  const canvas = fileCanvasName(node.file);
  const want = (title ?? canvas?.slice(0, -".canvas".length))?.toLowerCase();
  if (!want) return null;
  return all.find((p) => (canvas ? p.kind === "canvas" : p.kind !== "canvas") && p.title.trim().toLowerCase() === want) ?? null;
}

const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg)$/i;
export const isImagePath = (path: string) => IMAGE.test(path);
export const isAttachmentPath = (path: string) => !/\.(md|canvas)$/i.test(path);
export { baseName } from "../model";

// The record a text card holds when its whole text is one reference link,
// `[Label](aquamarine:<extension>/<id>)`: "<extension>/<id>" and the label.
export function soleRecord(text: string): { record: string; label: string } | null {
  const m = /^\[((?:[^\]\\]|\\.)*)\]\((aquamarine:[^)\s]+)\)$/.exec(text.trim());
  const ref = m && parseAnyRef(m[2]);
  return ref ? { record: `${ref.extensionId}/${ref.recordId}`, label: m![1].replace(/\\(.)/g, "$1") } : null;
}

const CARD_SIZE ={ note: { width: 400, height: 400 }, record: { width: 260, height: 60 } };

// A card for a note or canvas dropped at `at`, centred there, carrying the
// page's id so a rename or move keeps it.
export function pageCard(page: Page, pages: Map<string, Page>, at: { x: number; y: number }): FileNode {
  const { width, height } = CARD_SIZE.note;
  return { id: nodeId(), type: "file", file: pagePath(page, pages), [PAGE_FIELD]: page.id, x: Math.round(at.x - width / 2), y: Math.round(at.y - height / 2), width, height };
}

// A project card's rows, in canvas units: its name, then its open tasks. A
// finger's rows are taller.
const ROW = { mouse: 32, touch: 44 };
const PROJECT_PAD = 18;
const row = (coarse: boolean) => (coarse ? ROW.touch : ROW.mouse);
// How many rows fit under the name, and the height that holds `rows`.
export const projectRoom = (height: number, coarse: boolean) => Math.floor((height - PROJECT_PAD) / row(coarse)) - 1;
export const projectHeight = (rows: number, coarse: boolean) => PROJECT_PAD + (rows + 1) * row(coarse);
const NEW_ROWS = { mouse: 6, touch: 4 };

// A project's card, as high as its open tasks need, up to a few.
export function projectCard(store: Store, id: string, name: string, at: { x: number; y: number }): TextNode {
  const coarse = matchMedia(COARSE).matches;
  const open = projectTasks(store, id).open.length;
  const height = projectHeight(Math.max(1, Math.min(open, coarse ? NEW_ROWS.touch : NEW_ROWS.mouse)), coarse);
  return { ...recordCard("project", id, name, at), x: Math.round(at.x - PROJECT_WIDTH / 2), y: Math.round(at.y - height / 2), width: PROJECT_WIDTH, height };
}
const PROJECT_WIDTH = 300;

// A card for a task, event, project or routine: a text node holding one
// reference link, which Obsidian shows as a link.
export function recordCard(kind: Exclude<CoreKind, "note">, id: string, title: string, at: { x: number; y: number }): TextNode {
  const ref = coreRef(kind, id);
  const slash = ref.indexOf("/");
  return extensionCard(ref.slice(0, slash), ref.slice(slash + 1), title, at);
}

// A card for an extension's record, such as a person or a recipe.
export function extensionCard(extensionId: string, recordId: string, title: string, at: { x: number; y: number }): TextNode {
  const { width, height } = CARD_SIZE.record;
  return { id: nodeId(), type: "text", text: referenceMarkdown("", title || "Untitled", extensionId, recordId), x: Math.round(at.x - width / 2), y: Math.round(at.y - height / 2), width, height };
}
