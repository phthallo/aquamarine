import { Plugin, TextSelection, type Command, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView, type NodeView } from "prosemirror-view";
import { DOMSerializer, type Node } from "prosemirror-model";
import { fitTable, markCells, onPhone, onWidth } from "../table_fit";
import { schema } from "./markdown_doc";

const n = schema.nodes;

// The table the caret is in, and the row and column of its cell.
export interface CellAt { table: Node; pos: number; row: number; col: number }

export function cellAt(state: EditorState): CellAt | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d >= 2; d--) {
    if ($from.node(d).type !== n.table_cell) continue;
    return { table: $from.node(d - 2), pos: $from.before(d - 2), row: $from.index(d - 2), col: $from.index(d - 1) };
  }
  return null;
}

const width = (table: Node) => Math.max(...table.children.map((r) => r.childCount));
const cell = (row: number, align = "") => n.table_cell.create({ header: row === 0, align });
const alignOf = (table: Node, col: number) => (table.firstChild!.maybeChild(col)?.attrs.align as string) || "";

// The position inside cell (`row`, `col`) of the table at `pos`, at its end
// when `end` is set.
function inside(table: Node, pos: number, row: number, col: number, end = false) {
  let at = pos + 1;
  for (let r = 0; r < row; r++) at += table.child(r).nodeSize;
  const tr = table.child(row);
  at += 1;
  for (let c = 0; c < col; c++) at += tr.child(c).nodeSize;
  return at + 1 + (end ? tr.child(col).content.size : 0);
}

function rebuild(tr: Transaction, at: CellAt, rows: Node[], row: number, col: number) {
  const table = n.table.create(at.table.attrs, rows);
  tr.replaceWith(at.pos, at.pos + at.table.nodeSize, table);
  tr.setSelection(TextSelection.create(tr.doc, inside(table, at.pos, row, Math.min(col, table.child(row).childCount - 1))));
  return tr.scrollIntoView();
}

// An empty table of `rows` rows, the first a header row, and `cols` columns.
export function newTable(rows = 3, cols = 3) {
  return n.table.create(null, Array.from({ length: rows }, (_, r) => n.table_row.create(null, Array.from({ length: cols }, () => cell(r)))));
}

function emptyRow(table: Node, row: number) {
  return n.table_row.create(null, Array.from({ length: width(table) }, (_, c) => cell(row, alignOf(table, c))));
}

export function addRow(at: CellAt, after = at.row, col = at.col): (state: EditorState, dispatch?: (tr: Transaction) => void) => boolean {
  return (state, dispatch) => {
    if (dispatch) {
      const rows = [...at.table.children];
      rows.splice(after + 1, 0, emptyRow(at.table, after + 1));
      dispatch(rebuild(state.tr, at, rows, after + 1, col));
    }
    return true;
  };
}

export function addColumn(at: CellAt, after = at.col): (state: EditorState, dispatch?: (tr: Transaction) => void) => boolean {
  return (state, dispatch) => {
    if (dispatch) {
      const rows = at.table.children.map((row, r) => {
        const cells = [...row.children];
        while (cells.length < width(at.table)) cells.push(cell(r, alignOf(at.table, cells.length)));
        cells.splice(after + 1, 0, cell(r));
        return row.copy(n.table_row.create(null, cells).content);
      });
      dispatch(rebuild(state.tr, at, rows, at.row, after + 1));
    }
    return true;
  };
}

// The header row is the table's first line and is not removed on its own.
export function deleteRow(at: CellAt): (state: EditorState, dispatch?: (tr: Transaction) => void) => boolean {
  return (state, dispatch) => {
    if (at.row === 0) return false;
    if (dispatch) {
      const rows = at.table.children.filter((_, r) => r !== at.row);
      dispatch(rebuild(state.tr, at, rows, Math.min(at.row, rows.length - 1), at.col));
    }
    return true;
  };
}

export function deleteColumn(at: CellAt): (state: EditorState, dispatch?: (tr: Transaction) => void) => boolean {
  return (state, dispatch) => {
    if (width(at.table) < 2) return false;
    if (dispatch) {
      const rows = at.table.children.map((row) => row.copy(n.table_row.create(null, row.children.filter((_, c) => c !== at.col)).content));
      dispatch(rebuild(state.tr, at, rows, at.row, Math.max(0, at.col - 1)));
    }
    return true;
  };
}

// Tab and Shift-Tab go to the next and previous cell; Tab in the last cell
// adds a row.
export function goToCell(dir: 1 | -1): Command {
  return (state, dispatch) => {
    const at = cellAt(state);
    if (!at) return false;
    let { row, col } = at;
    col += dir;
    if (col >= at.table.child(row).childCount) { row++; col = 0; }
    if (col < 0) { row--; col = row >= 0 ? at.table.child(row).childCount - 1 : 0; }
    if (row < 0) return true;
    if (row >= at.table.childCount) return addRow(at, at.table.childCount - 1, 0)(state, dispatch);
    if (dispatch) dispatch(state.tr.setSelection(TextSelection.create(state.doc, inside(at.table, at.pos, row, col, true))).scrollIntoView());
    return true;
  };
}

// Puts the caret in the block after the table that ends at `end`: the empty
// paragraph there, or a new one.
function leaveTable(tr: Transaction, end: number) {
  const after = tr.doc.resolve(end).nodeAfter;
  if (after?.type !== n.paragraph || after.content.size) tr.insert(end, n.paragraph.create());
  return tr.setSelection(TextSelection.create(tr.doc, end + 1)).scrollIntoView();
}

// Set on the change that adds an empty line for the caret: until something is
// typed there the note's text is as it was.
export const EMPTY_LINE = "emptyLine";

// An empty line at the end that has the caret, which the note's text doesn't have.
export function onEmptyLine({ doc, selection }: EditorState) {
  return selection.empty && selection.$from.depth === 1 && doc.childCount > 1 && selection.$from.parent === doc.lastChild && !doc.lastChild.content.size && doc.lastChild.type === n.paragraph;
}

export const addEmptyLine = (state: EditorState) => leaveTable(state.tr, state.doc.content.size).setMeta(EMPTY_LINE, true).setMeta("addToHistory", false);

// A press in the empty page under a table or another block that text can't go on
// after puts the caret in an empty line under it.
export function pressUnder(view: EditorView, event: MouseEvent) {
  const { doc, selection } = view.state;
  const last = doc.lastChild;
  if (event.button !== 0 || event.shiftKey || !selection.empty || !last || [n.paragraph, n.heading, n.bullet_list, n.ordered_list].includes(last.type)) return false;
  const block = view.nodeDOM(doc.content.size - last.nodeSize);
  const target = event.target;
  if (!(block instanceof HTMLElement) || (target !== view.dom && target !== block)) return false;
  const text = block.querySelector(":scope > .table-scroll") ?? block;
  if (event.clientY <= text.getBoundingClientRect().bottom) return false;
  view.dispatch(addEmptyLine(view.state));
  view.focus();
  return true;
}

// Down from the last line of a table that ends the note. Where a block
// follows, also outside the callout or column that the table is in, the
// browser moves the caret there.
export const downFromTable: Command = (state, dispatch, view) => {
  const at = cellAt(state);
  if (!at || !state.selection.empty || at.row + 1 < at.table.childCount || !view?.endOfTextblock("down")) return false;
  const end = at.pos + at.table.nodeSize;
  const $end = state.doc.resolve(end);
  for (let d = $end.depth; d >= 0; d--) if ($end.indexAfter(d) < $end.node(d).childCount) return false;
  if (dispatch) dispatch(leaveTable(state.tr, end));
  return true;
};

// Enter goes to the cell below. In the last row it adds a row, or takes an
// empty one away and leaves the table, as Enter does in a list.
export const enterInCell: Command = (state, dispatch) => {
  const at = cellAt(state);
  if (!at) return false;
  if (at.row + 1 >= at.table.childCount) {
    const last = at.table.lastChild!;
    if (at.row === 0 || last.textContent || last.children.some((c) => c.content.size)) return addRow(at)(state, dispatch);
    if (dispatch) {
      const tr = state.tr;
      const end = at.pos + at.table.nodeSize;
      // The only row under the header stays: a new table starts with it.
      if (at.row > 1) tr.delete(end - 1 - last.nodeSize, end - 1);
      dispatch(leaveTable(tr, tr.mapping.map(end)));
    }
    return true;
  }
  if (dispatch) dispatch(state.tr.setSelection(TextSelection.create(state.doc, inside(at.table, at.pos, at.row + 1, Math.min(at.col, at.table.child(at.row + 1).childCount - 1), true))).scrollIntoView());
  return true;
};

// A table with "+ Row" under it and "+ Column" on its right. They show
// while the pointer or the caret is in the table.
export class TableView implements NodeView {
  dom: HTMLDivElement;
  contentDOM: HTMLElement;
  private buttons: HTMLElement[];
  constructor(view: EditorView, getPos: () => number | undefined) {
    this.dom = document.createElement("div");
    this.dom.className = "table-block";
    const scroll = document.createElement("div");
    scroll.className = "table-scroll";
    const table = document.createElement("table");
    this.contentDOM = document.createElement("tbody");
    table.append(this.contentDOM);
    scroll.append(table);
    const button = (cls: string, text: string, label: string, run: (at: CellAt) => Command) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = cls;
      b.textContent = text;
      b.setAttribute("aria-label", label);
      b.contentEditable = "false";
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.addEventListener("click", () => {
        const pos = getPos();
        if (pos == null) return;
        const current = view.state.doc.nodeAt(pos);
        if (current?.type !== n.table) return;
        const here = cellAt(view.state);
        const at = here && here.pos === pos ? here : { table: current, pos, row: current.childCount - 1, col: width(current) - 1 };
        run(at)(view.state, view.dispatch);
        view.focus();
      });
      return b;
    };
    this.buttons = [
      button("table-add-col", "+", "Add column", (at) => addColumn(at, width(at.table) - 1)),
      button("table-add-row", "+ Row", "Add row", (at) => addRow(at, at.table.childCount - 1))
    ];
    this.dom.append(scroll, ...this.buttons);
  }
  stopEvent(event: Event) { return this.buttons.some((b) => b.contains(event.target as globalThis.Node)); }
  ignoreMutation(mutation: MutationRecord | { type: "selection"; target: globalThis.Node }) {
    return mutation.type === "attributes" || this.buttons.some((b) => b.contains(mutation.target));
  }
}

// A cell drawn as the schema draws it, on which tableFit may set attributes.
export class CellView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  constructor(node: Node) {
    this.dom = this.contentDOM = DOMSerializer.renderSpec(document, node.type.spec.toDOM!(node)).dom as HTMLElement;
  }
  ignoreMutation(mutation: MutationRecord | { type: "selection"; target: globalThis.Node }) { return mutation.type === "attributes"; }
}

// Marks the columns with nothing in them, which get a least width.
const emptyColumns = new WeakMap<Node, boolean[]>();
export function markEmptyColumns() {
  return new Plugin({
    props: {
      decorations(state) {
        const marks: Decoration[] = [];
        state.doc.descendants((table, pos) => {
          if (table.type !== n.table) return !table.isTextblock;
          let empty = emptyColumns.get(table);
          if (!empty) emptyColumns.set(table, empty = Array.from({ length: width(table) }, (_, c) => table.children.every((row) => !row.maybeChild(c)?.content.size)));
          if (empty.some(Boolean)) table.forEach((row, at) => row.forEach((cell, inRow, c) => {
            const from = pos + 2 + at + inRow;
            if (empty[c]) marks.push(Decoration.node(from, from + cell.nodeSize, { class: "empty-column" }));
          }));
          return false;
        });
        return marks.length ? DecorationSet.create(state.doc, marks) : null;
      }
    }
  });
}

// Fits the tables to a phone (table_fit.ts). While the caret is in one its
// layout stays as it is, and is decided again once the caret leaves it.
export function tableFit() {
  return new Plugin({
    view(view) {
      const fitted = new WeakMap<globalThis.Node, Node>();
      const fit = (all: boolean) => {
        const caret = cellAt(view.state)?.pos;
        view.state.doc.descendants((node, pos) => {
          if (node.type !== n.table && node.type !== n.raw) return !node.isTextblock;
          const dom = view.nodeDOM(pos);
          if (!(dom instanceof HTMLElement) || (!all && fitted.get(dom) === node)) return false;
          const tables = dom.querySelectorAll("table");
          if (!all && pos === caret) tables.forEach(markCells);
          else {
            tables.forEach(fitTable);
            fitted.set(dom, node);
          }
          return false;
        });
      };
      return {
        update(_view, before) {
          if (onPhone() && (view.state.doc !== before.doc || !view.state.selection.eq(before.selection))) fit(false);
        },
        destroy: onWidth(view.dom, () => fit(true))
      };
    }
  });
}
