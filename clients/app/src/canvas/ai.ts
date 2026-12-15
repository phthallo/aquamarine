// What the AI is given about a canvas: the cards picked when Ctrl+J is
// pressed, and the text card an answer becomes when it is dropped there.
// Built from the canvas itself, not the screen, since a picked card scrolled
// out of view is not drawn.

import type { AiContext, AiRun } from "../types";
import { parseAnyRef } from "../references";
import { nodeId } from "./edit";
import type { Canvas, CanvasNode, TextNode } from "./model";

// A text card points as its first 200 characters, as the plan for Ctrl+J says.
export const CARD_TEXT_LIMIT = 200;
const SELECTION_LIMIT = 8000;
const LABEL_LIMIT = 48;

const CORE_KEYS = { note: "page_ids", task: "task_ids", event: "event_ids", project: "project_ids" } as const;
type CoreKey = (typeof CORE_KEYS)[keyof typeof CORE_KEYS];

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

// A text card that holds nothing but one reference link, as a task, event,
// project, routine or person card is stored.
function onlyRef(text: string) {
  const m = /^\s*\[((?:\\.|[^\]\\])*)\]\((aquamarine:[^)\s]+)\)\s*$/.exec(text);
  const ref = m && parseAnyRef(m[2]);
  return ref && { ref, label: m[1].replace(/\\(.)/g, "$1") };
}

// What a card says, for the selection: its text, label, link or file.
function words(node: CanvasNode, label: string) {
  if (label) return label;
  if (node.type === "text") return cut(squash(node.text), CARD_TEXT_LIMIT);
  if (node.type === "group") return squash(node.label || "");
  if (node.type === "link") return node.url;
  if (node.type === "file") return node.file;
  return "";
}

export interface CardLookups {
  // A note card's page, by its path, for a card without `x_aquamarine_page`.
  pageIdFor?: (path: string) => string | null;
  // The collection of an extension's record, by its link label, as its
  // reference claim names it; a reference itself does not name it.
  collectionOf?: (extensionId: string, label: string) => string | null;
}

// The context for the cards `ids` of `canvas`, in the order picked. Notes,
// tasks, events and projects go as their ids, as anywhere else in the app;
// the server reads them. A note card names its note by `x_aquamarine_page`,
// or by `pageIdFor` its path when it has none. An extension record goes as
// its ref with its label, as a record pointed at anywhere does, so an
// encrypted collection's label goes only under the capture opt-in. What
// the server cannot read from an id (text, groups, links, routines, records
// of an extension that is off) goes as the selection, one card a line.
// `label` names the cards for the thread's head.
export function cardsContext(canvas: Canvas, ids: string[], find: CardLookups = {}): { context: AiContext; label: string } {
  const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
  const context: AiContext = {};
  const lines: string[] = [];
  const labels: string[] = [];
  const add = (key: CoreKey, id: string) => {
    const list = (context[key] ??= []);
    if (!list.includes(id)) list.push(id);
  };
  for (const id of ids) {
    const node = byId.get(id);
    if (!node) continue;
    let label = "";
    if (node.type === "file") {
      const page = typeof node.x_aquamarine_page === "string" ? node.x_aquamarine_page : find.pageIdFor?.(node.file) ?? null;
      if (page) {
        add("page_ids", page);
        labels.push(node.file.replace(/^.*\//, "").replace(/\.md$/i, ""));
        continue;
      }
    }
    if (node.type === "text") {
      const found = onlyRef(node.text);
      const core = found?.ref.core;
      if (core && core.kind !== "routine") {
        add(CORE_KEYS[core.kind], core.id);
        labels.push(found.label);
        continue;
      }
      const collection = found && !core && find.collectionOf?.(found.ref.extensionId, found.label);
      if (found && collection) {
        const ref = `${found.ref.extensionId}/${collection}/${found.ref.recordId}`;
        if (!context.records?.includes(ref)) (context.records ??= []).push(ref);
        (context.labels ??= {})[ref] = cut(squash(found.label), LABEL_LIMIT);
        labels.push(found.label);
        continue;
      }
      if (found) label = found.label;
    }
    const text = words(node, label);
    if (!text) continue;
    lines.push(text);
    labels.push(text);
  }
  if (lines.length) context.selection = cut(lines.join("\n"), SELECTION_LIMIT);
  const first = labels[0] ? cut(squash(labels[0]), LABEL_LIMIT) : "";
  const label = labels.length > 1 ? `${first} and ${labels.length - 1} more` : first || "Canvas";
  return { context, label };
}

// The Markdown of the text card an answer dropped on a canvas becomes: the
// question in bold on the first line, then the answer.
export function answerCardText(question: string, answer: string) {
  const asked = squash(question).replace(/([\\*_[\]`])/g, "\\$1");
  return asked ? `**${asked}**\n\n${answer.trim()}` : answer.trim();
}

// The text of block `block` of a run, as a drag of it names it: an index
// into its blocks, or -1 for the reply of a run from before blocks.
export function answerBlockText(run: AiRun, block: number): string | null {
  if (block < 0) return run.reply?.trim() || null;
  const b = run.blocks?.[block];
  return b && b.type === "text" && b.text.trim() ? b.text : null;
}

const ANSWER_WIDTH = 360;
const LINE = 22;
const CHARS_PER_LINE = 44;

// A text card for `text`, centred on `at`, about as tall as the text.
export function answerCard(text: string, at: { x: number; y: number }): TextNode {
  const lines = text.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / CHARS_PER_LINE)), 0);
  const height = Math.min(480, Math.max(80, 24 + lines * LINE));
  return { id: nodeId(), type: "text", text, x: Math.round(at.x - ANSWER_WIDTH / 2), y: Math.round(at.y - height / 2), width: ANSWER_WIDTH, height };
}
