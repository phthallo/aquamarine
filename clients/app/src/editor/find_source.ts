import { isolateHistory } from "@codemirror/commands";
import { RangeSetBuilder, StateEffect, StateField, Transaction, type ChangeSet, type Extension, type Text, type TransactionSpec } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet } from "@codemirror/view";
import { EditedSince } from "../notify";
import { ending, follow, indexAt, occurrences, pattern, PAUSE, placeOf, placesIn, sideways, stepped, type Edit, type Finder, type FindQuery, type FindStatus, type Spot } from "./find";

interface Match { from: number; to: number }
// `places`: how many were changed, those no longer followed included.
interface Run { id: number; places: number; spots: Spot[] }
// `stale`: the text changed since `matches` were found.
interface State { query: FindQuery | null; matches: Match[]; at: number; anchor: number; stale: boolean; runs: Run[]; shown: DecorationSet }
interface Meta { query?: FindQuery | null; anchor?: number; at?: number; run?: Run }

const hit = Decoration.mark({ class: "find-hit" });
const current = Decoration.mark({ class: "find-hit find-now" });

function look(doc: Text, query: FindQuery | null): Match[] {
  const find = pattern(query);
  return find ? [...occurrences(doc.toString(), find)].map(([from, to]) => ({ from, to })) : [];
}

function draw(matches: Match[], at: number) {
  const found = new RangeSetBuilder<Decoration>();
  matches.forEach((m, i) => found.add(m.from, m.to, i === at ? current : hit));
  return found.finish();
}

// The last first, so that each is at its place in the text the one before it
// left.
function editsOf(changes: ChangeSet) {
  const edits: Edit[] = [];
  changes.iterChanges((from, to, _start, _end, text) => edits.push({ from, to, text: text.toString() }), true);
  return edits.reverse();
}

// The Markdown is searched and replaced as written, links included.
// Replacements run in `edit`.
export function sourceFinder(edit = (change: () => void) => change()): { finder: Finder; extension: Extension } {
  let view: EditorView | undefined;
  let report: ((status: FindStatus, loaded?: boolean) => void) | undefined;
  let nextRun = 0;
  const { gone, end } = ending();
  const meta = StateEffect.define<Meta>();

  const field = StateField.define<State>({
    create: () => ({ query: null, matches: [], at: -1, anchor: 0, stale: false, runs: [], shown: Decoration.none }),
    update(s, tr) {
      const asked = tr.effects.find((e) => e.is(meta))?.value as Meta | undefined;
      if (!tr.docChanged && !asked) return s;
      let { runs } = s;
      if (tr.docChanged && runs.length) {
        const edits = editsOf(tr.changes);
        runs = runs.map((r) => ({ ...r, spots: follow(r.spots, edits) }));
      }
      if (asked?.run) runs = [...runs.filter((r) => r.id !== asked.run!.id), asked.run];
      const kept = tr.docChanged ? tr.changes.mapPos(placeOf(s), 1) : s.anchor;
      // Searching all of a long note for each key would hold up typing.
      if (!asked) return { ...s, anchor: kept, runs, stale: !!s.query, shown: s.shown.map(tr.changes) };
      const query = asked.query === undefined ? s.query : asked.query;
      const anchor = asked.anchor ?? (query && !s.query ? tr.startState.selection.main.from : kept);
      const again = tr.docChanged || s.stale || asked.query !== undefined;
      const matches = again ? look(tr.newDoc, query) : s.matches;
      const at = asked.at ?? (again ? indexAt(matches, anchor) : s.at);
      return { query, matches, at, anchor, stale: false, runs, shown: draw(matches, at) };
    },
    provide: (f) => EditorView.decorations.from(f, (s) => s.shown)
  });

  const state = () => view?.state.field(field);
  const send = (value: Meta, spec: TransactionSpec = {}) => view!.dispatch(spec, { effects: meta.of(value) });
  // The state with the matches of the text as it is now.
  const fresh = () => {
    if (state()?.stale) send({});
    return state();
  };
  const change = (value: Meta, changes: { from: number; to: number; insert: string }[]) =>
    edit(() => send(value, { changes, annotations: isolateHistory.of("full") }));

  // Puts back what every spot of a run held, where the text the run left
  // there still stands, and answers how many were edited since.
  function turn(id: number, verb: "undo" | "redo") {
    const run = state()?.runs.find((r) => r.id === id);
    if (!view || !run) throw new EditedSince(verb);
    const changes: { from: number; to: number; insert: string }[] = [];
    const spots: Spot[] = [];
    let moved = 0;
    let last = 0;
    for (const { from, to, text, now, before, places } of run.spots) {
      if (text !== now || from < last) continue;
      last = to;
      changes.push({ from, to, insert: before });
      spots.push({ from: from + moved, to: from + moved + before.length, now: before, before: now, text: before, places });
      moved += before.length - now.length;
    }
    if (!spots.length) throw new EditedSince(verb);
    const places = placesIn(spots);
    change({ run: { id, places, spots } }, changes);
    return run.places - places;
  }

  const finder: Finder = {
    watch(fn) { report = fn; },
    search(query) { if (view) send({ query }); },
    step(by) {
      const s = fresh();
      if (!s?.matches.length) return;
      const at = stepped(s.at, by, s.matches.length);
      send({ at, anchor: s.matches[at].from });
    },
    replace(text) {
      const shown = state();
      const s = fresh();
      const m = s?.matches[s.at];
      // Typing broke the match that was shown, and the next one hasn't been.
      if (!m || (shown!.stale && m.from !== shown!.anchor)) return;
      change({ anchor: m.from + text.length }, [{ ...m, insert: text }]);
    },
    replaceAll(text) {
      const s = fresh();
      if (!s?.matches.length) return null;
      const spots: Spot[] = [];
      let moved = 0;
      for (const { from, to } of s.matches) {
        const start = from + moved;
        const before = view!.state.sliceDoc(from, to);
        const last = spots.at(-1);
        if (last?.to === start) {
          last.to += text.length;
          last.now = last.text += text;
          last.before += before;
          last.places++;
        } else spots.push({ from: start, to: start + text.length, now: text, before, text, places: 1 });
        moved += text.length - (to - from);
      }
      const id = nextRun++;
      const replaced = s.matches.length;
      change({ run: { id, places: replaced, spots } }, s.matches.map((m) => ({ ...m, insert: text })));
      return { replaced, links: 0, others: 0, undo: () => turn(id, "undo"), redo: () => turn(id, "redo"), gone };
    },
    rect() {
      const s = fresh();
      const m = s?.matches[s.at];
      if (!m) return null;
      // Only the lines near the window are drawn.
      const drawn = view!.viewport;
      if (m.from < drawn.from || m.to > drawn.to) view!.dispatch({ effects: EditorView.scrollIntoView(m.from, { y: "center" }) });
      const first = () => view!.coordsAtPos(m.from, 1);
      if (!first()) return null;
      return sideways(view!.contentDOM, () => {
        const a = first()!;
        const b = view!.coordsAtPos(m.to, -1) ?? a;
        const left = Math.min(a.left, b.left);
        return new DOMRect(left, a.top, Math.max(a.right, b.right) - left, b.bottom - a.top);
      });
    },
    selected() {
      const { from, to } = view?.state.selection.main ?? { from: 0, to: 0 };
      return view?.state.sliceDoc(from, to) ?? "";
    },
    focus() {
      if (!view) return;
      const s = fresh();
      const m = s?.matches[s.at];
      if (m) view.dispatch({ selection: { anchor: m.from, head: m.to } });
      view.focus();
    }
  };
  const extension = [field, ViewPlugin.define((v) => {
    view = v;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let loaded = false;
    const again = () => {
      if (v.composing) timer = setTimeout(again, PAUSE);
      else fresh();
    };
    return {
      update(u) {
        const next = u.state.field(field);
        if (next === u.startState.field(field)) return;
        clearTimeout(timer);
        loaded ||= u.transactions.some((tr) => tr.annotation(Transaction.remote));
        if (next.stale) { timer = setTimeout(again, PAUSE); return; }
        if (next.query) report?.({ count: next.matches.length, now: next.at + 1, fixed: false }, loaded);
        loaded = false;
      },
      destroy() { clearTimeout(timer); view = undefined; end(); }
    };
  })];
  return { finder, extension };
}
