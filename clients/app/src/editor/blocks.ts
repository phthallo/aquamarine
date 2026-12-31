import { Plugin, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type { Node } from "prosemirror-model";
import { schema, isList } from "./markdown_doc";
import { listText } from "../live_list";
import { markerWidth, shares, widthDigits, withWidth } from "../columns";
import { nextTask } from "../next_task";
import { draggable, dropTarget, type Payload } from "../dnd";

// Moving blocks in the rich editor. What moves is a block of the page, of a
// column, of a callout or of a quote, or one item of a list. A move puts
// the same node somewhere else, so the page's Markdown changes by that
// block's text moving (markdown_doc.ts says which blocks keep their text).

const n = schema.nodes;

// Where a block lands: at a position between blocks or list items, or as a
// new column to the left or right of the block or column at `beside`.
export type Drop = { at: number } | { beside: number; side: "left" | "right" };

const holdsBlocks = (node: Node) => node.type === n.doc || node.type === n.column || node.type === n.callout || node.type === n.blockquote;
const moves = (node: Node, parent: Node) => (node.type === n.list_item ? isList(parent) : holdsBlocks(parent));

// Whether a layout has text between its first line and its first column.
const headText = (columns: Node) => /\n[^\n]*\S/.test(columns.attrs.head);
// Whether two lists read as one list when their items stand together.
const sameKind = (a: Node, b: Node) => a.type === b.type && (a.type === n.bullet_list ? a.attrs.bullet === b.attrs.bullet : a.attrs.delim === b.attrs.delim);

export function moveBlock(state: EditorState, from: number, drop: Drop): Transaction | null {
  const { doc } = state;
  if (from < 0 || from > doc.content.size) return null;
  const $from = doc.resolve(from);
  const node = $from.nodeAfter;
  if (!node || !moves(node, $from.parent)) return null;

  // Taking the only block of a list, quote or column takes that too, and so
  // on outwards. A callout keeps its title, a column its link definitions
  // and a layout the text before its first column, so those are left with
  // an empty line.
  let cut = { from, to: from + node.nodeSize };
  let refill = false;
  for (let depth = $from.depth; depth > 0 && $from.node(depth).childCount === 1; depth--) {
    const around = $from.node(depth);
    const last = around.type === n.column && $from.node(depth - 1).childCount === 1 && headText($from.node(depth - 1));
    if (around.type === n.callout || (around.type === n.column && around.attrs.refs) || last) { refill = true; break; }
    cut = { from: $from.before(depth), to: $from.after(depth) };
  }
  // The layout the block leaves, when the layout itself stays.
  let layout: number | null = null;
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type === n.columns && $from.before(depth) < cut.from) { layout = $from.before(depth); break; }
  }

  const target = "at" in drop ? drop.at : drop.beside;
  if (target < 0 || target > doc.content.size) return null;
  if ((target > cut.from && target < cut.to) || (target >= from && target <= from + node.nodeSize)) return null;
  const $target = doc.resolve(target);
  // A layout moves between the page's blocks only.
  if (node.type === n.columns && ("beside" in drop || $target.depth > 0)) return null;

  // An item that leaves its list becomes a list of its own.
  const list = $from.parent;
  const block = node.type === n.list_item ? list.type.create(list.type === n.ordered_list ? { ...list.attrs, order: 1 } : list.attrs, node) : node;

  const tr = state.tr;
  const remove = () => {
    const a = tr.mapping.map(cut.from, 1);
    const b = tr.mapping.map(cut.to, -1);
    if (refill) tr.replaceWith(a, b, n.paragraph.create());
    else tr.delete(a, b);
  };
  if ("at" in drop) {
    // A list of the same kind next to the drop takes the item: two such
    // lists with only a blank line between them are one list in Markdown.
    const joins = (other: Node | null, start: number) => node.type === n.list_item && !!other && sameKind(other, list) && !(start >= cut.from && start + other.nodeSize <= cut.to);
    const before = $target.nodeBefore;
    const next = $target.nodeAfter;
    if (!holdsBlocks($target.parent)) {
      if (!isList($target.parent) || node.type !== n.list_item) return null;
      tr.insert(target, node);
    } else if (before && joins(before, target - before.nodeSize)) tr.insert(target - 1, node);
    else if (joins(next, target)) tr.insert(target + 1, node);
    else tr.insert(target, block);
    remove();
  } else {
    const beside = $target.nodeAfter;
    if (!beside || target === cut.from) return null;
    const column = n.column.create(null, block);
    const left = drop.side === "left";
    if (beside.type === n.column) {
      tr.insert(left ? target : target + beside.nodeSize, column);
      remove();
    } else if ($target.depth > 0) {
      return null;
    } else if (beside.type === n.columns) {
      tr.insert(left ? target + 1 : target + beside.nodeSize - 1, column);
      remove();
    } else {
      // The block may be inside the one it lands beside, which stays
      // without it, so it leaves before the two are put side by side.
      remove();
      const at = tr.mapping.map(target, -1);
      const rest = tr.doc.nodeAt(at)!;
      const other = n.column.create(null, rest);
      tr.replaceWith(at, at + rest.nodeSize, n.columns.create(null, left ? [column, other] : [other, column]));
    }
  }

  // A layout that lost a column and has one left becomes that column's
  // blocks, unless it holds text that only the layout's own lines keep.
  if (layout != null && !refill && doc.nodeAt(cut.from)!.type === n.column) {
    const at = tr.mapping.map(layout, 1);
    const left = tr.doc.nodeAt(at);
    const kept = left && (headText(left) || left.firstChild?.attrs.refs);
    if (left?.type === n.columns && left.childCount === 1 && !kept) tr.replaceWith(at, at + left.nodeSize, left.firstChild!.content);
  }
  // An item dropped at the end of its own list stays where it is.
  return tr.doc.eq(doc) ? null : tr;
}

// Sets the width, in percent, of every column of the layout at `layout`.
export function setColumnWidths(state: EditorState, layout: number, widths: number[]): Transaction | null {
  const columns = state.doc.nodeAt(layout);
  if (columns?.type !== n.columns || columns.childCount !== widths.length) return null;
  const tr = state.tr;
  columns.forEach((column, offset, i) => {
    const next = withWidth(column.attrs.marker, widths[i]);
    if (next !== column.attrs.marker) tr.setNodeMarkup(layout + 1 + offset, undefined, { ...column.attrs, marker: next });
  });
  return tr.docChanged ? tr : null;
}

// The share of its row each column takes, as the attribute the stylesheet
// sizes it by.
export function columnWidths() {
  return new Plugin({
    props: {
      decorations(state) {
        const found: Decoration[] = [];
        state.doc.descendants((node, pos) => {
          if (node.type !== n.columns) return !node.isTextblock;
          const share = shares(node.children.map((c) => markerWidth(c.attrs.marker)));
          node.forEach((column, offset, i) => found.push(Decoration.node(pos + 1 + offset, pos + 1 + offset + column.nodeSize, { "data-width": widthDigits(share[i]) })));
          return true;
        });
        return found.length ? DecorationSet.create(state.doc, found) : null;
      }
    }
  });
}

// A node with its place on screen and, in `inner`, what can be dropped
// into it: a layout's columns, the blocks of a column, callout or quote,
// and the items of a list or of the lists in an item.
interface Box { pos: number; node: Node; rect: DOMRect; inner: Box[] }

function collect(view: EditorView, parent: Node, start: number): Box[] {
  const out: Box[] = [];
  parent.forEach((node, offset) => {
    const pos = start + offset;
    const dom = view.nodeDOM(pos);
    if (dom instanceof HTMLElement) out.push({ pos, node, rect: dom.getBoundingClientRect(), inner: innerOf(view, node, pos) });
  });
  return out;
}

// The block of the page at height `y`, or the nearest one. The page's
// blocks stand one below the other, so the search halves them and measures
// only the ones it lands on.
function topAt(view: EditorView, y: number): Box | null {
  const doc = view.state.doc;
  const starts: number[] = [];
  doc.forEach((_, offset) => starts.push(offset));
  if (!starts.length) return null;
  const rects = new Map<number, DOMRect | null>();
  const rect = (i: number) => {
    if (!rects.has(i)) {
      const dom = view.nodeDOM(starts[i]);
      rects.set(i, dom instanceof HTMLElement ? dom.getBoundingClientRect() : null);
    }
    return rects.get(i)!;
  };
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const r = rect(mid);
    if (!r) return nearest(collect(view, doc, 0), y, "y");
    if (r.bottom < y) lo = mid + 1;
    else hi = mid;
  }
  let i = lo;
  const at = rect(i);
  const above = i > 0 ? rect(i - 1) : null;
  if (!at) return nearest(collect(view, doc, 0), y, "y");
  if (above && y < at.top && y - above.bottom <= at.top - y) i -= 1;
  const node = doc.child(i);
  return { pos: starts[i], node, rect: rect(i)!, inner: innerOf(view, node, starts[i]) };
}

function innerOf(view: EditorView, node: Node, pos: number): Box[] {
  if (node.type === n.columns || isList(node) || holdsBlocks(node)) return collect(view, node, pos + 1);
  const out: Box[] = [];
  if (node.type === n.list_item) node.forEach((child, offset) => { if (isList(child)) out.push(...collect(view, child, pos + 1 + offset + 1)); });
  return out;
}

const within = (b: Box, y: number) => y >= b.rect.top && y <= b.rect.bottom;

// The box at `at` along one axis, or the nearest one.
function nearest(list: Box[], at: number, axis: "x" | "y"): Box | null {
  const [lo, hi] = axis === "y" ? (["top", "bottom"] as const) : (["left", "right"] as const);
  let best: Box | null = null;
  let gap = Infinity;
  for (const b of list) {
    const d = at < b.rect[lo] ? b.rect[lo] - at : at > b.rect[hi] ? at - b.rect[hi] : 0;
    if (d < gap) { best = b; gap = d; }
  }
  return best;
}

const GUTTER = 22;
const HANDLE_HEIGHT = 24;
// The narrowest a column is dragged to, in percent.
const MIN_WIDTH = 5;
const EDGE = 6;
// How far in from a block's left or right edge, or from a column's edge, a
// drop makes a new column.
const SIDE = 40;
const COLUMN_SIDE = 12;

// The innermost block or list item under the pointer, with where its
// handle goes, and the block of the page it is in when that is another.
interface Hover { block: Box; left: number; outer: Box | null }

// Whether these columns stand one below the other, as in a narrow tile.
const stacked = (columns: Box[]) => columns.length > 1 && columns[1].rect.top >= columns[0].rect.bottom;

function hovered(top: Box, x: number, y: number): Hover | null {
  if (!within(top, y)) return null;
  let found = { block: top, left: top.rect.left - GUTTER };
  for (let at = top; ;) {
    const next = at.node.type === n.columns && !stacked(at.inner)
      ? at.inner.find((c) => x >= c.rect.left - GUTTER && x <= c.rect.right)
      : at.inner.find((b) => within(b, y));
    if (!next) break;
    // An item's handle stands clear of the list's markers.
    const edge = next.node.type !== n.list_item ? next.rect.left : isList(at.node) ? at.rect.left : next.rect.left - GUTTER;
    if (next.node.type !== n.column) found = { block: next, left: edge - GUTTER };
    at = next;
  }
  return { ...found, outer: found.block === top ? null : top };
}

// Where the caret goes in a block or list item that is an empty line, else null.
function emptyLine({ node, pos }: Box): number | null {
  const line = node.type === n.list_item && node.childCount === 1 ? node.firstChild! : node;
  return line.type === n.paragraph && !line.content.size ? pos + (line === node ? 1 : 2) : null;
}

export interface Target { drop: Drop; line: { left: number; top: number; width: number; height: number } }

const across = (rect: DOMRect, top: number) => ({ left: rect.left, top: top - 1, width: rect.width, height: 2 });
const down = (rect: DOMRect, left: number) => ({ left: left - 1, top: rect.top, width: 2, height: rect.height });

// Whether `moved` may land among the boxes inside `b`.
function enters(b: Box, moved: Node) {
  if (isList(b.node) || b.node.type === n.list_item) return moved.type === n.list_item;
  return !moved.type.isInGroup("layout");
}

function locate(list: Box[], moved: Node, x: number, y: number): Target | null {
  const b = nearest(list, y, "y");
  if (!b) return null;
  const inner = enters(b, moved) ? b.inner : [];
  if (inner.length && b.node.type === n.columns && y >= b.rect.top + EDGE && y <= b.rect.bottom - EDGE) {
    // Stacked columns have no side to drop a new column at.
    if (stacked(inner)) return locate(nearest(inner, y, "y")!.inner, moved, x, y);
    const column = nearest(inner, x, "x")!;
    if (x < column.rect.left + COLUMN_SIDE) return { drop: { beside: column.pos, side: "left" }, line: down(column.rect, column.rect.left) };
    if (x > column.rect.right - COLUMN_SIDE) return { drop: { beside: column.pos, side: "right" }, line: down(column.rect, column.rect.right) };
    return locate(column.inner, moved, x, y);
  }
  if (inner.length && b.node.type !== n.columns && y >= Math.max(b.rect.top + EDGE, inner[0].rect.top) && y <= Math.min(b.rect.bottom - EDGE, inner[inner.length - 1].rect.bottom)) {
    return locate(inner, moved, x, y);
  }
  const after = y > (b.rect.top + b.rect.bottom) / 2;
  return { drop: { at: after ? b.pos + b.node.nodeSize : b.pos }, line: across(b.rect, after ? b.rect.bottom : b.rect.top) };
}

// Where the block at `from` would land if dropped at this point.
export function dropAt(view: EditorView, from: number, x: number, y: number): Target | null {
  const moved = view.state.doc.nodeAt(from);
  const top = topAt(view, y);
  if (!top || !moved) return null;
  let target: Target | null;
  const beside = moved.type !== n.columns && top.node.type !== n.columns && within(top, y);
  if (beside && x > top.rect.right - SIDE) {
    target = { drop: { beside: top.pos, side: "right" }, line: down(top.rect, top.rect.right) };
  } else if (beside && x >= top.rect.left && x < top.rect.left + SIDE) {
    target = { drop: { beside: top.pos, side: "left" }, line: down(top.rect, top.rect.left) };
  } else {
    target = locate([top], moved, x, y);
  }
  return target && moveBlock(view.state, from, target.drop) ? target : null;
}

interface Grip { layout: number; index: number; left: Box; right: Box; row: DOMRect }

// The boundary between two columns the pointer is on.
function gripAt(top: Box, x: number, y: number): Grip | null {
  if (top.node.type !== n.columns || !within(top, y)) return null;
  for (let i = 1; i < top.inner.length; i++) {
    const left = top.inner[i - 1];
    const right = top.inner[i];
    // Columns stacked in a narrow tile have no boundary to drag.
    if (right.rect.top >= left.rect.bottom) continue;
    if (x >= left.rect.right - 2 && x <= right.rect.left + 2) return { layout: top.pos, index: i, left, right, row: top.rect };
  }
  return null;
}

// The element that scrolls the page the editor is on.
function scroller(host: HTMLElement): Element {
  const doc = host.ownerDocument;
  for (let el = host.parentElement; el; el = el.parentElement) {
    if (/auto|scroll/.test(doc.defaultView!.getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight) return el;
  }
  return doc.scrollingElement ?? doc.documentElement;
}

function label(node: Node) {
  if (node.type === n.columns) return "Columns";
  if (node.type === n.live_list) return listText(node.attrs.source)?.heading || "Live list";
  const text = node.textBetween(0, node.content.size, " ", " ").trim().replace(/\s+/g, " ");
  return text.length > 40 ? `${text.slice(0, 40)}…` : text || "Block";
}

function el(tag: string, className: string, title = "") {
  const dom = document.createElement(tag);
  dom.className = className;
  dom.contentEditable = "false";
  if (title) { dom.title = title; dom.setAttribute("aria-label", title); }
  return dom;
}

// How near the top or bottom of the page's scroller a drag scrolls it, and
// by how much each frame.
const SCROLL_EDGE = 48;
const SCROLL_STEP = 12;

const onCheckbox = (e: MouseEvent) => (e.target as Element).matches("li.todo > input");

export interface LineInsert { shown: () => boolean; open: (at: number, button: HTMLElement) => void }

// A handle beside the block or list item under the pointer that drags it
// elsewhere, a second one for the block of the page it is in, and the
// boundary between two columns, which drags to resize them. A touch or a
// pen that cannot hover gets them for the block it presses. They are drawn
// over the editor's host element, which the stylesheet makes their
// positioning parent. An empty line under the mouse, or else the one with
// the caret, has "+" in the handle's place, which calls `insert` with the
// caret's position there.
export function blockHandles(insert?: LineInsert) {
  return new Plugin({
    view(view) {
      const host = view.dom.parentElement!;
      const handle = el("button", "block-handle", "Drag to move");
      const outerHandle = el("button", "block-handle outer", "Drag to move the whole block");
      const line = el("div", "block-drop");
      const grip = el("div", "column-grip", "Drag to resize");
      const plus = el("button", "block-handle block-insert", "Insert") as HTMLButtonElement;
      const parts = [handle, outerHandle, line, grip, plus];
      for (const part of parts) { part.hidden = true; host.append(part); }
      // The handles work by pointer only, so they are not tab stops.
      for (const button of [handle, outerHandle]) { (button as HTMLButtonElement).type = "button"; button.tabIndex = -1; }
      plus.type = "button";
      plus.setAttribute("aria-haspopup", "listbox");
      plus.setAttribute("aria-expanded", "false");

      let hover: Hover | null = null;
      let gripped: Grip | null = null;
      let target: Target | null = null;
      let resizing = false;
      let held: { from: number; x: number; y: number } | null = null;

      const place = (dom: HTMLElement, at: { left: number; top: number; width?: number; height?: number }) => {
        const origin = host.getBoundingClientRect();
        dom.style.left = `${at.left - origin.left}px`;
        dom.style.top = `${at.top - origin.top}px`;
        if (at.width != null) dom.style.width = `${at.width}px`;
        if (at.height != null) dom.style.height = `${at.height}px`;
        dom.hidden = false;
      };

      const pageEdge = () => (host.closest(".doc")?.getBoundingClientRect().left ?? -Infinity) + 2;
      const show = (next: Hover | null) => {
        hover = next;
        handle.hidden = outerHandle.hidden = true;
        placeHandles(next);
        placePlus();
      };
      // The empty line that "+" is on, as the caret's position in it.
      let plusAt: number | null = null;
      const caretLine = (): Hover | null => {
        const { empty, $from } = view.state.selection;
        if (!empty || $from.parent.type !== n.paragraph || $from.parent.content.size) return null;
        if (!view.hasFocus() && host.ownerDocument.activeElement !== plus) return null;
        const at = view.coordsAtPos($from.pos);
        const y = (at.top + at.bottom) / 2;
        const top = topAt(view, y);
        const found = top && hovered(top, at.left, y);
        return found && emptyLine(found.block) === $from.pos ? found : null;
      };
      const placePlus = () => {
        const on = insert?.shown() && view.editable && !resizing && !held;
        const at = !on ? null : hover && emptyLine(hover.block) != null ? hover : caretLine();
        plusAt = at && emptyLine(at.block);
        // Not hidden and shown again: it would lose the focus.
        if (!at) { plus.hidden = true; return; }
        place(plus, { left: Math.max(pageEdge(), at.left), top: at.block.rect.top });
      };
      const placeHandles = (next: Hover | null) => {
        if (!next) return;
        // A narrow tile has less room beside the text than the handles
        // take; they stay on the page, the outer one a row up when the two
        // would cover each other.
        const edge = pageEdge();
        const inner = { left: Math.max(edge, next.left), top: next.block.rect.top };
        if (!insert?.shown() || emptyLine(next.block) == null) place(handle, inner);
        if (!next.outer) return;
        const outer = { left: Math.max(edge, Math.min(next.left, next.outer.rect.left - GUTTER) - GUTTER), top: next.outer.rect.top };
        if (outer.left + GUTTER > inner.left && Math.abs(outer.top - inner.top) < HANDLE_HEIGHT) outer.top = inner.top - HANDLE_HEIGHT;
        place(outerHandle, outer);
      };

      const point = (x: number, y: number) => {
        const top = topAt(view, y);
        gripped = top && gripAt(top, x, y);
        grip.hidden = true;
        if (gripped) place(grip, { left: gripped.left.rect.right, top: gripped.row.top, width: gripped.right.rect.left - gripped.left.rect.right, height: gripped.row.height });
        show(top && hovered(top, x, y));
      };
      // A touch on a checkbox ticks it: the handle would come up under the
      // finger and take the click, or the mouse move a browser sends before it.
      let ticking = false;
      const moved = (e: MouseEvent) => {
        if (resizing || e.buttons || parts.includes(e.target as HTMLElement) || (ticking && onCheckbox(e))) return;
        point(e.clientX, e.clientY);
      };
      const pressed = (e: PointerEvent) => {
        ticking = e.pointerType !== "mouse" && onCheckbox(e);
        if (e.pointerType === "mouse" || resizing || parts.includes(e.target as HTMLElement)) return;
        if (ticking) return show(null);
        point(e.clientX, e.clientY);
      };
      const left = (e: MouseEvent) => {
        if (resizing || host.contains(e.relatedTarget as globalThis.Node | null)) return;
        show(null);
        grip.hidden = true;
      };
      host.addEventListener("mousemove", moved);
      host.addEventListener("pointerdown", pressed);
      host.addEventListener("mouseleave", left);
      plus.addEventListener("click", () => { if (plusAt != null) insert!.open(plusAt, plus); });
      // "+" follows the caret's line as the focus comes and goes and as what
      // is above it changes height.
      const focusMoved = () => nextTask(() => { if (!view.isDestroyed) placePlus(); });
      host.addEventListener("focusin", focusMoved);
      host.addEventListener("focusout", focusMoved);
      const sizes = new ResizeObserver(() => placePlus());
      sizes.observe(view.dom);

      // A drag held near the top or bottom of the page scrolls it, which a
      // finger on the handle cannot do otherwise.
      let frame = 0;
      const aim = () => {
        target = held ? dropAt(view, held.from, held.x, held.y) : null;
        line.hidden = true;
        if (target) place(line, target.line);
      };
      const scroll = () => {
        frame = 0;
        if (!held) return;
        const page = scroller(host);
        const box = page === host.ownerDocument.scrollingElement ? { top: 0, bottom: host.ownerDocument.defaultView!.innerHeight } : page.getBoundingClientRect();
        const by = held.y < box.top + SCROLL_EDGE ? -SCROLL_STEP : held.y > box.bottom - SCROLL_EDGE ? SCROLL_STEP : 0;
        const before = page.scrollTop;
        if (by) page.scrollTop += by;
        if (page.scrollTop === before) return;
        aim();
        frame = requestAnimationFrame(scroll);
      };

      const dragged = (outer: boolean) => (outer ? hover?.outer : hover?.block);
      for (const [button, outer] of [[handle, false], [outerHandle, true]] as const) {
        const drag = draggable((): Payload => ({ type: "block", view, from: dragged(outer)?.pos ?? -1 }), () => { const b = dragged(outer); return b ? label(b.node) : ""; }, true);
        button.addEventListener("pointerdown", drag.onpointerdown);
        button.addEventListener("touchstart", drag.ontouchstart, { passive: true });
      }
      // Keeps the editor's selection where it is while a handle is pressed.
      for (const part of parts) part.addEventListener("mousedown", (e) => e.preventDefault());

      const untarget = dropTarget(host, {
        accepts: (p) => p.type === "block" && p.view === view,
        over(p, e) {
          // The pressed handle stays: a touch stops reporting to an
          // element that is no longer displayed.
          for (const part of parts) if (!part.classList.contains("drag-source")) part.hidden = true;
          held = p.type === "block" ? { from: p.from, x: e.clientX, y: e.clientY } : null;
          aim();
          if (!frame) frame = requestAnimationFrame(scroll);
        },
        leave() {
          held = null;
          target = null;
          line.hidden = true;
          placePlus();
        },
        drop(p) {
          const tr = p.type === "block" && target ? moveBlock(view.state, p.from, target.drop) : null;
          if (tr) view.dispatch(tr.scrollIntoView());
        }
      });

      // Ends the column resize in progress, if any.
      let stopResize = () => {};
      grip.addEventListener("pointerdown", (down) => {
        if (down.button !== 0 || !gripped) return;
        stopResize();
        down.preventDefault();
        const { layout, index, row } = gripped;
        const win = host.ownerDocument.defaultView!;
        resizing = true;
        host.classList.add("resizing-columns");
        const drag = (e: PointerEvent) => {
          const columns = view.state.doc.nodeAt(layout);
          if (columns?.type !== n.columns || !row.width) return;
          const share = shares(columns.children.map((c) => markerWidth(c.attrs.marker))).map(Math.round);
          const before = share.slice(0, index - 1).reduce((a, b) => a + b, 0);
          const pair = share[index - 1] + share[index];
          const at = Math.round(((e.clientX - row.left) / row.width) * 100 - before);
          const first = Math.min(pair - MIN_WIDTH, Math.max(MIN_WIDTH, at));
          share[index - 1] = first;
          share[index] = pair - first;
          const tr = setColumnWidths(view.state, layout, share);
          if (tr) view.dispatch(tr);
        };
        const stop = () => {
          resizing = false;
          host.classList.remove("resizing-columns");
          grip.hidden = true;
          win.removeEventListener("pointermove", drag);
          win.removeEventListener("pointerup", stop);
          win.removeEventListener("pointercancel", stop);
          stopResize = () => {};
        };
        stopResize = stop;
        win.addEventListener("pointermove", drag);
        win.addEventListener("pointerup", stop);
        win.addEventListener("pointercancel", stop);
      });

      return {
        update(_view, prev) {
          // The boxes were measured for the old page.
          if (prev.doc !== view.state.doc && !resizing) { show(null); grip.hidden = true; }
          else if (!prev.selection.eq(view.state.selection)) placePlus();
        },
        destroy() {
          stopResize();
          untarget();
          held = null;
          cancelAnimationFrame(frame);
          sizes.disconnect();
          host.removeEventListener("focusin", focusMoved);
          host.removeEventListener("focusout", focusMoved);
          host.removeEventListener("mousemove", moved);
          host.removeEventListener("pointerdown", pressed);
          host.removeEventListener("mouseleave", left);
          for (const part of parts) part.remove();
        }
      };
    }
  });
}
