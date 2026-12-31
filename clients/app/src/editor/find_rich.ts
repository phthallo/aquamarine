import { Fragment, type Mark, type Node } from "prosemirror-model";
import { NodeSelection, Plugin, PluginKey, TextSelection, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import { closeHistory } from "prosemirror-history";
import { EditedSince } from "../notify";
import { ending, follow, indexAt, occurrences, pattern, PAUSE, placeOf, placesIn, sideways, stepped, type Edit, type Finder, type FindQuery, type FindStatus, type Spot } from "./find";
import { schema, wikiLabel, wikiTarget } from "./markdown_doc";
import { isDraft, openDraftAt, readableLabel } from "./rich";
import { namesImage } from "../markdown";
import { keptPosition } from "./kept_position";

// A match in the rich editor. `from` orders the matches: it is `start`, and
// in a callout's title, which is an attribute of the block, a fraction more.
// `whole`: it is all of a link's words, which can't be replaced with nothing.
interface Match { from: number; start: number; end: number; title?: { from: number; to: number }; fixed?: "link" | "other"; whole?: boolean }

// `put` and `took` are `now` and `before` with their marks.
interface TextSpot extends Spot { put: Fragment; took: Fragment }
interface TitleSpot { from: number; now: string; before: string; places: number }
// `places`: how many were changed, those no longer followed included.
interface Run { id: number; places: number; spots: TextSpot[]; titles: TitleSpot[] }

interface State {
  query: FindQuery | null;
  matches: Match[];
  at: number;
  anchor: number;
  // The text changed since `matches` were found.
  stale: boolean;
  runs: Run[];
  shown: DecorationSet | null;
}

interface Meta { query?: FindQuery | null; anchor?: number; at?: number; run?: Run }

// A power of two, so that the fractions stay exact.
const TITLE = 2 ** 17;
const LEAF = "\uFFFC";
const n = schema.nodes;
const linkOf = (marks: readonly Mark[]) => schema.marks.link.isInSet(marks);

const ADDRESS = /\b[a-z][a-z\d+.-]*:\/\/[^\s<>\uFFFC]+|\bwww\.[^\s<>\uFFFC]+/giu;
// What Replace leaves in a callout's title, which is kept as Markdown: a
// [[name]], a link to a record, and an address.
const TITLE_LINK = new RegExp(`\\[\\[[^\\]\\n]*\\]\\]|\\[(?:\\\\.|[^\\]\\\\\\n])*\\]\\(aquamarine:[^)\\s]*\\)|\\]\\((?:[^()\\n]|\\([^()\\n]*\\))*\\)|${ADDRESS.source}`, "giu");

// A stretch of a block's text. `size` for one that stands for a node, or for
// a link shown by another label.
interface Piece { i: number; end: number; at: number; size: number; link: Mark | undefined; named: boolean; code: boolean }

function findIn(doc: Node, find: RegExp, reference: (node: Node) => string): Match[] {
  const found: Match[] = [];
  const has = (text: string) => text.search(find) >= 0;
  doc.descendants((node, pos) => {
    if (node.type === n.callout && !isDraft(node)) {
      const title = String(node.attrs.title);
      const links = has(title) ? [...occurrences(title, TITLE_LINK)] : [];
      for (const [from, to] of occurrences(title, find)) {
        const fixed = links.some(([a, b]) => from < b && to > a);
        const whole = !fixed && title[from - 1] === "[" && title.startsWith("](", to);
        found.push({ from: pos + from / TITLE, start: pos, end: pos + node.nodeSize, title: { from, to }, ...(fixed && { fixed: "link" as const }), ...(whole && { whole }) });
      }
    }
    if (node.type === n.raw || node.type === n.drawing) {
      const { source } = node.attrs;
      if (has(node.type === n.raw ? String(source).replace(/<[^>]*>/g, " ") : source)) found.push({ from: pos, start: pos, end: pos + node.nodeSize, fixed: "other" });
      return false;
    }
    if (!node.isTextblock) return true;
    let text = "";
    const pieces: Piece[] = [];
    const add = (chars: string, at: number, size: number, link?: Mark, named = false, code = false) => {
      if (chars) pieces.push({ i: text.length, end: text.length + chars.length, at, size, link, named, code });
      text += chars;
    };
    node.forEach((child, offset) => {
      const at = pos + 1 + offset;
      const link = linkOf(child.marks);
      if (child.isText) {
        const label = link && readableLabel(child.text!, String(link.attrs.href));
        if (label || link?.attrs.href === child.text) {
          if (has(label || "") || has(child.text!)) found.push({ from: at, start: at, end: at + child.nodeSize, fixed: "link" });
          add(LEAF, at, child.nodeSize, link, true);
        } else add(child.text!, at, 0, link, false, !!node.type.spec.code || !!schema.marks.code.isInSet(child.marks));
      } else if (child.type === n.wikilink) {
        const raw = String(child.attrs.raw);
        add(raw.startsWith("!") && namesImage(wikiTarget(raw)) ? LEAF : wikiLabel(raw), at, child.nodeSize, undefined, true);
      } else if (child.type === n.reference) add(reference(child), at, child.nodeSize, undefined, true);
      else add(child.type === n.hard_break ? "\n" : LEAF, at, child.nodeSize);
    });
    let addresses: [number, number][] | undefined;
    let p = 0;
    for (const [from, to] of occurrences(text, find)) {
      while (pieces[p].end <= from) p++;
      let q = p;
      while (pieces[q].end < to) q++;
      const first = pieces[p], final = pieces[q];
      const start = first.size ? first.at : first.at + from - first.i;
      const end = final.size ? final.at + final.size : final.at + to - final.i;
      const last = found.at(-1);
      if (last?.start === start && last.end === end) continue;
      const { link } = first;
      const over = pieces.slice(p, q + 1);
      addresses ??= [...occurrences(text, ADDRESS)];
      const fixed = over.some((piece) => piece.named || piece.link !== link) || (!over.every((piece) => piece.code) && addresses.some(([a, b]) => from < b && to > a));
      const whole = !fixed && !!link && from === first.i && to === final.end && pieces[p - 1]?.link !== link && pieces[q + 1]?.link !== link;
      found.push({ from: start, start, end, ...(fixed && { fixed: "link" as const }), ...(whole && { whole }) });
    }
    return false;
  });
  return found.sort((a, b) => a.from - b.from);
}

function draw(doc: Node, matches: Match[], at: number) {
  if (!matches.length) return null;
  const blocks = new Map<number, Decoration>();
  const found: Decoration[] = [];
  matches.forEach((m, i) => {
    const now = i === at;
    if (!m.title && m.fixed !== "other") found.push(Decoration.inline(m.start, m.end, { class: now ? "find-hit find-now" : "find-hit" }));
    else if (now || !blocks.has(m.start)) blocks.set(m.start, Decoration.node(m.start, m.end, { "data-find": now ? "now" : "hit" }));
  });
  return DecorationSet.create(doc, [...found, ...blocks.values()]);
}

// What each step of a transaction took out and put in, the last first within
// a step, so that each is at its place in the text the one before it left.
function editsOf(tr: Transaction): Edit[] {
  return tr.steps.flatMap((_, i) => {
    const after = tr.docs[i + 1] ?? tr.doc;
    const edits: Edit[] = [];
    tr.mapping.maps[i].forEach((from, to, start, end) => {
      const text = after.textBetween(start, end, LEAF, LEAF);
      // The size of a block's edges isn't that of their text.
      edits.unshift({ from, to, text: text.length === end - start ? text : LEAF.repeat(end - start) });
    });
    return edits;
  });
}

// A title is an attribute of its block: a change to it replaces the token
// that opens the block.
const followTitles = (titles: TitleSpot[], edits: Edit[]) => titles.flatMap((t) => {
  let at = t.from;
  for (const { from, to, text } of edits) {
    if (from <= at && to > at && !(from === at && to === at + 1 && text.length === 1)) return [];
    if (to <= at) at += text.length - (to - from);
  }
  return [{ ...t, from: at }];
});

const textOf = (content: Fragment) => content.textBetween(0, content.size, LEAF, LEAF);
const spotOf = (from: number, put: Fragment, took: Fragment, places: number): TextSpot => {
  const now = textOf(put);
  return { from, to: from + put.size, now, before: textOf(took), text: now, put, took, places };
};

const key = new PluginKey<State>("find");

// `reference` is the name shown for a link to a record. Replacements run in
// `edit`.
export function richFinder(reference: (node: Node) => string, edit = (change: () => void) => change()): { finder: Finder; plugin: Plugin<State> } {
  let view: EditorView | undefined;
  let report: ((status: FindStatus, loaded?: boolean) => void) | undefined;
  let held: { state: State; doc: Node } | undefined;
  let loaded = false;
  let ends: (() => void)[] = [];
  let nextRun = 0;

  const statusOf = ({ matches, at }: State): FindStatus => ({ count: matches.length, now: at + 1, fixed: !!matches[at]?.fixed });
  const look = (doc: Node, query: FindQuery | null) => {
    const find = pattern(query);
    return find ? findIn(doc, find, reference) : [];
  };

  const plugin = new Plugin<State>({
    key,
    state: {
      // The editor makes a new state for a text changed elsewhere: the
      // search goes on in it, but what was replaced can't be undone.
      init(_config, { doc }) {
        const query = held?.state.query ?? null;
        const matches = look(doc, query);
        let anchor = held ? placeOf(held.state) : 0;
        if (held && matches.length) anchor = keptPosition(held.doc, doc)(Math.floor(anchor), true) + (anchor % 1);
        const at = indexAt(matches, anchor);
        loaded = !!held;
        return { query, matches, anchor, at, stale: false, runs: [], shown: draw(doc, matches, at) };
      },
      apply(tr, s, before) {
        const meta: Meta | undefined = tr.getMeta(key);
        if (!tr.docChanged && !meta) return s;
        let { runs } = s;
        if (tr.docChanged && runs.length) {
          const edits = editsOf(tr);
          runs = runs.map((r) => ({ ...r, spots: follow(r.spots, edits), titles: followTitles(r.titles, edits) }));
        }
        if (meta?.run) runs = [...runs.filter((r) => r.id !== meta.run!.id), meta.run];
        const place = placeOf(s);
        const kept = tr.docChanged ? tr.mapping.map(Math.floor(place)) + (place % 1) : s.anchor;
        // Searching all of a long note for each key would hold up typing.
        if (!meta) return { ...s, anchor: kept, runs, stale: !!s.query, shown: s.shown?.map(tr.mapping, tr.doc) ?? null };
        const query = meta.query === undefined ? s.query : meta.query;
        const anchor = meta.anchor ?? (query && !s.query ? before.selection.from : kept);
        const again = tr.docChanged || s.stale || meta.query !== undefined;
        const matches = again ? look(tr.doc, query) : s.matches;
        const at = meta.at ?? (again ? indexAt(matches, anchor) : s.at);
        return { query, matches, anchor, at, stale: false, runs, shown: draw(tr.doc, matches, at) };
      }
    },
    props: { decorations: (state) => key.getState(state)?.shown },
    view(v) {
      view = v;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const again = () => {
        if (v.composing) timer = setTimeout(again, PAUSE);
        else fresh();
      };
      const update = () => {
        const next = key.getState(v.state)!;
        const changed = next !== held?.state;
        held = { state: next, doc: v.state.doc };
        if (!changed) return;
        clearTimeout(timer);
        if (next.stale) timer = setTimeout(again, PAUSE);
        else if (next.query) report?.(statusOf(next), loaded);
        loaded = false;
      };
      update();
      return {
        update,
        destroy() {
          clearTimeout(timer);
          for (const end of ends) end();
          ends = [];
        }
      };
    }
  });

  const state = () => (view && !view.isDestroyed ? key.getState(view.state) : undefined);
  const send = (tr: Transaction, meta: Meta) => view!.dispatch(tr.setMeta(key, meta));
  // The state with the matches of the text as it is now.
  const fresh = () => {
    if (state()?.stale) send(view!.state.tr, {});
    return state();
  };
  // The mark keeps a short replacement from being taken for typing.
  const change = (tr: Transaction, meta: Meta) => edit(() => send(tr.setMeta("uiEvent", "replace"), meta));

  // Puts back what every spot of a run held, where the text the run left
  // there still stands, and answers how many were edited since.
  function turn(id: number, verb: "undo" | "redo") {
    const run = state()?.runs.find((r) => r.id === id);
    if (!view || !run) throw new EditedSince(verb);
    const { tr, doc } = view.state;
    const titles: TitleSpot[] = [];
    for (const { from, now, before, places } of run.titles) {
      const node = from < doc.content.size ? doc.nodeAt(from) : null;
      if (node?.type !== n.callout || node.attrs.title !== now) continue;
      tr.setNodeAttribute(from, "title", before);
      titles.push({ from, now: before, before: now, places });
    }
    const spots: TextSpot[] = [];
    let moved = 0;
    let last = 0;
    for (const { from, to, text, now, put, took, places } of run.spots) {
      if (text !== now || from < last || !doc.resolve(from).parent.inlineContent) continue;
      // Made bold or a link since, for example.
      if (!doc.slice(from, to).content.eq(put)) continue;
      last = to;
      tr.replaceWith(from + moved, to + moved, took);
      spots.push(spotOf(from + moved, took, put, places));
      moved += took.size - put.size;
    }
    const places = placesIn(titles) + placesIn(spots);
    if (!places) throw new EditedSince(verb);
    for (const t of titles) t.from = tr.mapping.map(t.from);
    change(closeHistory(tr), { run: { id, places, spots, titles } });
    view.dispatch(closeHistory(view.state.tr));
    return run.places - places;
  }

  const finder: Finder = {
    watch(fn) { report = fn; },
    search(query) {
      if (view && !view.isDestroyed) send(view.state.tr, { query });
    },
    step(by) {
      const s = fresh();
      if (!s?.matches.length) return;
      const at = stepped(s.at, by, s.matches.length);
      send(view!.state.tr, { at, anchor: s.matches[at].from });
    },
    replace(text) {
      const shown = state();
      const s = fresh();
      const m = s?.matches[s.at];
      // Typing broke the match that was shown, and the next one hasn't been.
      if (!m || (shown!.stale && m.from !== shown!.anchor)) return;
      if (m.fixed || (m.whole && !text)) return finder.step(1);
      const tr = closeHistory(view!.state.tr);
      if (m.title) {
        const title = String(tr.doc.nodeAt(m.start)!.attrs.title);
        tr.setNodeAttribute(m.start, "title", title.slice(0, m.title.from) + text + title.slice(m.title.to));
      } else tr.replaceWith(m.start, m.end, text ? schema.text(text, tr.doc.nodeAt(m.start)!.marks) : Fragment.empty);
      change(tr, { anchor: m.from + (m.title ? text.length / TITLE : text.length) });
    },
    replaceAll(text) {
      const s = fresh();
      if (!s?.matches.length) return null;
      const { doc } = view!.state;
      const tr = closeHistory(view!.state.tr);
      const spots: TextSpot[] = [];
      const titles: TitleSpot[] = [];
      const left = { link: 0, other: 0 };
      let moved = 0;
      let grown = 0;
      for (const m of s.matches) {
        if (m.fixed || (m.whole && !text)) { left[m.fixed ?? "link"]++; continue; }
        if (m.title) {
          let t = titles.at(-1);
          if (t?.from !== m.start) {
            const title = String(doc.nodeAt(m.start)!.attrs.title);
            titles.push(t = { from: m.start, now: title, before: title, places: 0 });
            grown = 0;
          }
          t.now = t.now.slice(0, m.title.from + grown) + text + t.now.slice(m.title.to + grown);
          t.places++;
          grown += text.length - (m.title.to - m.title.from);
          continue;
        }
        const before = doc.slice(m.start, m.end).content;
        const now = text ? Fragment.from(schema.text(text, doc.nodeAt(m.start)!.marks)) : Fragment.empty;
        tr.replaceWith(m.start + moved, m.end + moved, now);
        const last = spots.at(-1);
        if (last?.to === m.start + moved) spots[spots.length - 1] = spotOf(last.from, last.put.append(now), last.took.append(before), last.places + 1);
        else spots.push(spotOf(m.start + moved, now, before, 1));
        moved += now.size - before.size;
      }
      for (const t of titles) {
        t.from = tr.mapping.map(t.from);
        tr.setNodeAttribute(t.from, "title", t.now);
      }
      const replaced = placesIn(titles) + placesIn(spots);
      if (!replaced) return { replaced, links: left.link, others: left.other, undo: () => 0, redo: () => 0, gone: Promise.resolve() };
      const id = nextRun++;
      change(tr, { run: { id, places: replaced, spots, titles } });
      view!.dispatch(closeHistory(view!.state.tr));
      const { gone, end } = ending();
      ends.push(end);
      return { replaced, links: left.link, others: left.other, undo: () => turn(id, "undo"), redo: () => turn(id, "redo"), gone };
    },
    rect() {
      const s = fresh();
      const m = s?.matches[s.at];
      if (!m) return null;
      openDraftAt(view!, m.start);
      const drawn = [...view!.dom.querySelectorAll<HTMLElement>(".find-now, :is(.raw-block, .note-drawing)[data-find='now'], [data-find='now'] > .callout-title")]
        // An address shown by its readable label is hidden behind it.
        .map((el) => (el.matches(".url-raw") ? el.previousElementSibling ?? el : el));
      const seen = drawn.find((el) => el.getClientRects().length) ?? view!.domAtPos(m.start).node.parentElement;
      return seen ? sideways(seen, () => {
        const boxes = drawn.filter((el) => el.getClientRects().length).map((el) => el.getBoundingClientRect());
        const [first, last] = boxes.length ? [boxes[0], boxes.at(-1)!] : [seen.getBoundingClientRect(), seen.getBoundingClientRect()];
        const left = Math.min(first.left, last.left);
        return new DOMRect(left, first.top, Math.max(first.right, last.right) - left, last.bottom - first.top);
      }) : null;
    },
    selected() {
      if (!view) return "";
      const { from, to } = view.state.selection;
      return view.state.doc.textBetween(from, to, "\n", LEAF);
    },
    focus() {
      if (!view) return;
      const s = fresh();
      const m = s?.matches[s.at];
      if (m?.title) {
        const input = (view.nodeDOM(m.start) as HTMLElement | null)?.querySelector<HTMLInputElement>(".callout-name");
        input?.focus({ preventScroll: true });
        input?.setSelectionRange(m.title.from, m.title.to);
        return;
      }
      if (m) {
        const { tr, doc } = view.state;
        view.dispatch(tr.setSelection(m.fixed === "other" ? NodeSelection.create(doc, m.start) : TextSelection.between(doc.resolve(m.start), doc.resolve(m.end))));
      }
      view.focus();
    }
  };
  return { finder, plugin };
}
