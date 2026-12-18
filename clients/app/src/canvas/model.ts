// A canvas page's body: a JSON Canvas 1.0 file (https://jsoncanvas.org/spec/1.0/),
// the same text as the `.canvas` file in the workspace folder. Fields this
// app does not know, on the file, a node or an edge, are kept as they were,
// as Obsidian keeps them.
//
// This file is imported by the store, so it stays free of imports.

export type Side = "top" | "right" | "bottom" | "left";
export type End = "none" | "arrow";

interface NodeBase { id: string; x: number; y: number; width: number; height: number; color?: string; [field: string]: unknown }
export interface TextNode extends NodeBase { type: "text"; text: string; x_aquamarine_shape?: string }
// A shape is a text card drawn as that shape; Obsidian, which does not know
// the field, keeps it and shows a text card. A frame is a group node.
export const SHAPE_FIELD = "x_aquamarine_shape";
export const SHAPES = ["rectangle", "ellipse", "diamond", "sticky"] as const;
export type Shape = (typeof SHAPES)[number];
export const shapeOf = (node: CanvasNode): Shape | null =>
  node.type === "text" && (SHAPES as readonly string[]).includes(node[SHAPE_FIELD] as string) ? node[SHAPE_FIELD] as Shape : null;
// The canvas's background pattern; dots when unset or unknown.
export const BACKGROUND_FIELD = "x_aquamarine_background";
export const BACKGROUNDS = ["dots", "grid", "lines", "none"] as const;
export type Background = (typeof BACKGROUNDS)[number];
export const backgroundOf = (canvas: Canvas): Background =>
  (BACKGROUNDS as readonly string[]).includes(canvas[BACKGROUND_FIELD] as string) ? canvas[BACKGROUND_FIELD] as Background : "dots";
// An image the canvas is drawn over, to annotate it: an attachment by
// name, at (0, 0) and the given size in canvas units. It is locked: it
// cannot be selected, moved or erased, and cards and ink go on top.
// Obsidian keeps the field and shows the canvas without it.
export const IMAGE_FIELD = "x_aquamarine_image";
export interface CanvasImage { file: string; width: number; height: number }
const IMAGE_LIMIT = 20000;
export const imageOf = (canvas: Canvas): CanvasImage | null => {
  const v = canvas[IMAGE_FIELD] as Partial<CanvasImage> | undefined;
  if (!v || typeof v !== "object" || typeof v.file !== "string" || !v.file) return null;
  const size = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n > 0 && n <= IMAGE_LIMIT;
  return size(v.width) && size(v.height) ? { file: v.file, width: v.width!, height: v.height! } : null;
};
// A card made from a note carries the note's id in PAGE_FIELD, so it
// still finds the note when the path no longer matches.
export const PAGE_FIELD = "x_aquamarine_page";
export interface FileNode extends NodeBase { type: "file"; file: string; subpath?: string; x_aquamarine_page?: string }
export interface LinkNode extends NodeBase { type: "link"; url: string }
export interface GroupNode extends NodeBase { type: "group"; label?: string; background?: string; backgroundStyle?: "cover" | "ratio" | "repeat" }
// A node may also have a type outside NODE_TYPES, such as an Obsidian
// plugin's, with only the fields of NodeBase checked: test `type` before
// reading a type's own fields.
export type CanvasNode = TextNode | FileNode | LinkNode | GroupNode;

export interface CanvasEdge {
  id: string; fromNode: string; toNode: string;
  fromSide?: Side; toSide?: Side; fromEnd?: End; toEnd?: End; color?: string; label?: string;
  [field: string]: unknown;
}

export interface Canvas { nodes: CanvasNode[]; edges: CanvasEdge[]; [field: string]: unknown }

// An arrow with an end that is not on a card. JSON Canvas edges must name
// two nodes, so these live in their own top-level list, which Obsidian keeps
// but does not draw. Each end is a card (`fromNode`, with an optional side)
// or a whole-number point (`from`). An arrow moves between this list and
// `edges`, keeping its id, as its ends are attached and detached.
export const ARROWS = "x_aquamarine_arrows";
export type At = [number, number];
export interface FreeArrow {
  id: string; fromNode?: string; toNode?: string; from?: At; to?: At;
  fromSide?: Side; toSide?: Side; fromEnd?: End; toEnd?: End; color?: string; label?: string;
  [field: string]: unknown;
}
// An edge or a free arrow: what the canvas draws as an arrow.
export type Arrow = CanvasEdge | FreeArrow;
export type ArrowEnd = "from" | "to";
export const nodeField = (end: ArrowEnd) => (end === "from" ? "fromNode" : "toNode");
export const sideField = (end: ArrowEnd) => (end === "from" ? "fromSide" : "toSide");
export const isPoint = (v: unknown): v is At => Array.isArray(v) && v.length === 2 && v.every((x) => Number.isInteger(x) && Math.abs(x) <= POINT_LIMIT);

// JSON Canvas preset colours: red, orange, yellow, green, cyan, purple.
export const PRESET_COLORS = ["1", "2", "3", "4", "5", "6"] as const;
// The CSS custom property holding a preset's theme colour; null for any other
// colour, such as a hex one. A 2D canvas needs the value read from it.
export const presetVar = (color: string | undefined) => (color && (PRESET_COLORS as readonly string[]).includes(color) ? `--canvas-c${color}` : null);
export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const NODE_TYPES = ["text", "file", "link", "group"];
const SIDES = ["top", "right", "bottom", "left"];
const ENDS = ["none", "arrow"];
const NODE_LIMIT = 5000;
const EDGE_LIMIT = 10000;
const BODY_LIMIT = 2 * 1024 * 1024;
const POINT_LIMIT = 1_000_000_000;
const NEEDS: Record<string, string> = { text: "text", file: "file", link: "url" };

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const holdsNul = (v: unknown): boolean =>
  typeof v === "string" ? v.includes("\0")
    : Array.isArray(v) ? v.some(holdsNul)
      : isObject(v) && Object.entries(v).some(([k, x]) => k.includes("\0") || holdsNul(x));

// JSON text holds a NUL only as an escape, \u0000, that no backslash escapes.
const NUL_ESCAPE = /(?:^|[^\\])(?:\\\\)*\\u0000/;

// The first thing that keeps `body` from being a canvas the server stores,
// worded as the server's 422 (crates/aquamarine-server/src/routes/pages/canvas.rs),
// or null. An empty body is an empty canvas.
export function canvasProblem(body: string): string | null {
  return check(body).problem;
}

function check(body: string): { problem: string | null; canvas?: Record<string, unknown> } {
  if (body === "") return { problem: null, canvas: {} };
  // UTF-8 takes at most 3 bytes for each UTF-16 unit.
  if (body.length * 3 > BODY_LIMIT && new TextEncoder().encode(body).length > BODY_LIMIT) return { problem: "is too long (maximum is 2 MB)" };
  let canvas: unknown;
  try { canvas = JSON.parse(body); } catch { return { problem: "is not a JSON object" }; }
  if (!isObject(canvas)) return { problem: "is not a JSON object" };
  if (NUL_ESCAPE.test(body) && Object.values(canvas).some(holdsNul)) return { problem: "holds a NUL character" };
  const problem = shapeProblem(canvas);
  return problem ? { problem } : { problem: null, canvas };
}

function shapeProblem(canvas: Record<string, unknown>): string | null {
  for (const key of ["nodes", "edges", ARROWS]) {
    if (key in canvas && !Array.isArray(canvas[key])) return `has ${key} that is not a list`;
  }
  const nodes = (canvas.nodes ?? []) as unknown[];
  const edges = (canvas.edges ?? []) as unknown[];
  const arrows = (canvas[ARROWS] ?? []) as unknown[];
  if (nodes.length > NODE_LIMIT) return `has more than ${NODE_LIMIT} nodes`;
  const lists = [["edge", edges], ["free arrow", arrows]] as const;
  for (const [what, list] of lists) if (list.length > EDGE_LIMIT) return `has more than ${EDGE_LIMIT} ${what}s`;
  const ids = new Set<string>();
  const nodeIds = new Set<string>();
  for (const [i, node] of nodes.entries()) {
    const n = i + 1;
    if (!isObject(node)) return `node ${n} is not an object`;
    const id = node.id;
    if (typeof id !== "string" || !id) return `node ${n} has no id`;
    if (ids.has(id)) return `node ${n} repeats the id "${id}"`;
    ids.add(id);
    nodeIds.add(id);
    // A type no spec names (an Obsidian plugin's) is kept as it is.
    const type = node.type;
    if (typeof type !== "string" || !type) return `node ${n} has no type`;
    for (const field of ["x", "y", "width", "height"]) {
      if (!Number.isInteger(node[field])) return `node ${n} has no whole-number ${field}`;
    }
    const needs = NEEDS[type];
    if (needs && typeof node[needs] !== "string") return `node ${n} has no ${needs}`;
  }
  // An edge names a card at each end; a free arrow a card or a point.
  for (const [what, list] of lists) {
    for (const [i, item] of list.entries()) {
      const at = `${what} ${i + 1}`;
      if (!isObject(item)) return `${at} is not an object`;
      const id = item.id;
      if (typeof id !== "string" || !id) return `${at} has no id`;
      if (ids.has(id)) return `${at} repeats the id "${id}"`;
      ids.add(id);
      for (const end of ["from", "to"] as const) {
        const field = nodeField(end), card = item[field], free = list === arrows;
        if ((card !== undefined || !free) && (typeof card !== "string" || !nodeIds.has(card))) return `${at} has a ${field} that names no node`;
        if (!free) continue;
        if (end in item && !isPoint(item[end])) return `${at} has a ${end} that is not a whole-number point`;
        if ((card === undefined) === !(end in item)) return `${at} needs one of ${field} and ${end}`;
      }
      for (const [field, allowed] of [["fromSide", SIDES], ["toSide", SIDES], ["fromEnd", ENDS], ["toEnd", ENDS]] as const) {
        if (field in item && !(typeof item[field] === "string" && allowed.includes(item[field] as string))) return `${at} has an unknown ${field}`;
      }
    }
  }
  return null;
}

// A node id as Obsidian makes them: 16 hex digits.
export function nodeId() {
  return [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The canvas in `body`, or null when it is not one the server would store.
export function parseCanvas(body: string): Canvas | null {
  const { canvas } = check(body);
  if (!canvas) return null;
  return { ...canvas, nodes: (canvas.nodes ?? []) as CanvasNode[], edges: (canvas.edges ?? []) as CanvasEdge[] };
}

// The file text, written as Obsidian writes it (its app.js, 1.15.1): tabs,
// no space after a colon, and an object or array of plain values on one
// line. A canvas Obsidian saved and this app read back is then the same text.
export function serializeCanvas(canvas: Canvas): string {
  return lines(canvas as unknown as Json).join("\n");
}

function lines(value: Json | undefined): string[] {
  if (value === undefined) return ["null"];
  const plain = (v: Json | undefined) => typeof v !== "object";
  if (plain(value) || !value) return [JSON.stringify(value)];
  if (Array.isArray(value)) {
    if (value.every(plain)) return [JSON.stringify(value)];
    const out = ["["];
    value.forEach((item, i) => {
      const inner = lines(item);
      inner.forEach((line, j) => out.push(`\t${line}${j === inner.length - 1 && i < value.length - 1 ? "," : ""}`));
    });
    out.push("]");
    return out;
  }
  if (Object.values(value).every(plain)) return [JSON.stringify(value)];
  const keys = Object.keys(value).filter((k) => value[k] !== undefined);
  const out = ["{"];
  keys.forEach((key, i) => {
    const inner = lines(value[key]);
    inner[0] = `${JSON.stringify(key)}:${inner[0]}`;
    inner.forEach((line, j) => out.push(`\t${line}${j === inner.length - 1 && i < keys.length - 1 ? "," : ""}`));
  });
  out.push("}");
  return out;
}

// The note a file card's path names, as the server reads it: "Folder/Note.md"
// is "Note"; a path to any other file names no note.
export function fileNoteTitle(path: string): string | null {
  const name = baseName(path);
  if (!/\.md$/i.test(name)) return null;
  const title = name.slice(0, -3).replace(/^[ \t\n\v\f\r]+/, "").replace(/[ \t\n\v\f\r\0]+$/, "");
  return title || null;
}

// The name a file card showing a canvas links by, as the server reads it:
// "Plans/Board.canvas" is "Board.canvas", which goes only to a canvas.
export function fileCanvasName(path: string): string | null {
  const name = baseName(path);
  return /^.+\.canvas$/i.test(name) ? `${name.slice(0, -7)}.canvas` : null;
}

// The Markdown of each text card, for the links and references they hold.
export function canvasTexts(canvas: Canvas): string[] {
  return canvas.nodes.flatMap((n) => (n.type === "text" ? [n.text] : []));
}

// The notes and canvases a canvas's file cards show: by id where a card
// carries one, else by the link name of its path.
export function fileNotes(canvas: Canvas): { ids: string[]; titles: string[] } {
  const ids = new Set<string>(), titles = new Set<string>();
  for (const n of canvas.nodes) {
    if (n.type !== "file") continue;
    if (typeof n.x_aquamarine_page === "string") ids.add(n.x_aquamarine_page);
    else {
      const title = fileNoteTitle(n.file) ?? fileCanvasName(n.file);
      if (title != null) titles.add(title);
    }
  }
  return { ids: [...ids], titles: [...titles] };
}
