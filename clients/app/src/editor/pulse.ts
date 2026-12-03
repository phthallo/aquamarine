import { Plugin, PluginKey, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { isHistoryTransaction } from "prosemirror-history";

// Text the editor changed for the user, rather than typed by them, flashes
// briefly: an input rule's rewrite, undo and redo, an accepted suggestion.
// A transaction asks for it with markPulse(tr); input rules and history are
// recognised without asking.

export const PULSE_MS = 620;

const key = new PluginKey<Pulse[]>("pulse");

interface Pulse { from: number; to: number; born: number }

export function markPulse(tr: Transaction) {
  return tr.setMeta(key, "add");
}

// The ranges of the final document that tr inserted or rewrote. A pure
// deletion has nothing left to show, so the character before the gap stands
// in for it.
function changedRanges(tr: Transaction): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  tr.mapping.maps.forEach((map, i) => {
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      const rest = tr.mapping.slice(i + 1);
      let from = rest.map(newStart, -1);
      let to = rest.map(newEnd, 1);
      if (from === to) from = Math.max(0, from - 1);
      out.push({ from, to });
    });
  });
  const size = tr.doc.content.size;
  return out.filter((r) => r.to > r.from && r.to <= size && tr.doc.textBetween(r.from, r.to, "", "￼").trim() !== "");
}

function wanted(tr: Transaction, state: EditorState) {
  if (!tr.docChanged) return false;
  if (tr.getMeta(key) === "add" || isHistoryTransaction(tr)) return true;
  return state.plugins.some((p) => (p.spec as { isInputRules?: boolean }).isInputRules && tr.getMeta(p));
}

export function pulses(now: () => number = () => performance.now()) {
  return new Plugin<Pulse[]>({
    key,
    state: {
      init: () => [],
      apply(tr, list, _old, state) {
        const born = now();
        let next = list
          .filter((p) => born - p.born < PULSE_MS)
          .map((p) => ({ ...p, from: tr.mapping.map(p.from, 1), to: tr.mapping.map(p.to, -1) }))
          .filter((p) => p.to > p.from);
        if (tr.getMeta(key) === "expire") return next;
        if (wanted(tr, state)) next = next.concat(changedRanges(tr).map((r) => ({ ...r, born })));
        return next;
      }
    },
    props: {
      decorations(state) {
        const list = key.getState(state)!;
        if (!list.length) return null;
        const at = now();
        // The delay keeps the fade on time when a redraw recreates the span.
        return DecorationSet.create(state.doc, list.map((p) =>
          Decoration.inline(p.from, p.to, { class: "pulse", style: `animation-delay: -${Math.round(at - p.born)}ms` })));
      }
    },
    view(view) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const schedule = () => {
        clearTimeout(timer);
        const list = key.getState(view.state)!;
        if (!list.length) return;
        const oldest = Math.min(...list.map((p) => p.born));
        timer = setTimeout(() => {
          if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(key, "expire").setMeta("addToHistory", false));
        }, Math.max(0, oldest + PULSE_MS - now()));
      };
      return {
        update(_v, prev) { if (key.getState(view.state) !== key.getState(prev)) schedule(); },
        destroy() { clearTimeout(timer); }
      };
    }
  });
}
