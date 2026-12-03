import { Plugin, PluginKey, TextSelection, type Command, type EditorState, type Selection } from "prosemirror-state";

// Alt+Up selects the next larger piece of the page around the selection:
// the word, the formatted run, the line, then each list, quote or column
// around it, then the page. Alt+Down goes back the way it came.

interface Step { from: number; to: number }

const key = new PluginKey<Step[]>("scopes");

// Each range around the selection, smallest first.
function candidates(state: EditorState): Step[] {
  const { $from, $to, from, to } = state.selection;
  const out: Step[] = [];
  const parent = $from.parent;
  if (parent.isTextblock && $from.sameParent($to)) {
    const start = $from.start();
    const text = parent.textBetween(0, parent.content.size, undefined, "￼");
    let a = $from.parentOffset;
    let b = $to.parentOffset;
    while (a > 0 && /[\p{L}\p{N}_'’-]/u.test(text[a - 1])) a--;
    while (b < text.length && /[\p{L}\p{N}_'’-]/u.test(text[b])) b++;
    out.push({ from: start + a, to: start + b });
    for (const mark of $from.marks()) {
      let s = $from.index();
      let e = s;
      while (s > 0 && mark.isInSet(parent.child(s - 1).marks)) s--;
      while (e < parent.childCount && mark.isInSet(parent.child(e).marks)) e++;
      let pos = start;
      let markFrom = start;
      for (let i = 0; i < e; i++) {
        if (i === s) markFrom = pos;
        pos += parent.child(i).nodeSize;
      }
      out.push({ from: markFrom, to: pos });
    }
  }
  for (let d = $from.sharedDepth(to); d >= 0; d--) out.push({ from: $from.start(d), to: $from.end(d) });
  return out.sort((x, y) => (x.to - x.from) - (y.to - y.from)).filter((r) => r.from <= from && r.to >= to);
}

export const growSelection: Command = (state, dispatch) => {
  const cur = state.selection;
  for (const c of candidates(state)) {
    const next = TextSelection.between(state.doc.resolve(c.from), state.doc.resolve(c.to));
    if (next.from > cur.from || next.to < cur.to || (next.from === cur.from && next.to === cur.to)) continue;
    if (dispatch) {
      const stack = key.getState(state) ?? [];
      dispatch(state.tr.setSelection(next).setMeta(key, [...stack, { from: cur.from, to: cur.to }]).scrollIntoView());
    }
    return true;
  }
  return false;
};

export const shrinkSelection: Command = (state, dispatch) => {
  const stack = key.getState(state) ?? [];
  const last = stack[stack.length - 1];
  if (!last) return false;
  if (dispatch) {
    const sel = TextSelection.create(state.doc, last.from, last.to);
    dispatch(state.tr.setSelection(sel).setMeta(key, stack.slice(0, -1)).scrollIntoView());
  }
  return true;
};

// The ranges grown from, kept until the selection moves any other way.
export function scopes() {
  return new Plugin<Step[]>({
    key,
    state: {
      init: () => [],
      apply(tr, stack, old, next) {
        const meta = tr.getMeta(key) as Step[] | undefined;
        if (meta) return meta;
        if (tr.docChanged || !same(old.selection, next.selection)) return [];
        return stack;
      }
    }
  });
}

const same = (a: Selection, b: Selection) => a.from === b.from && a.to === b.to;
