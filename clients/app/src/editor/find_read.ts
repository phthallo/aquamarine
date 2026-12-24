import { indexAt, occurrences, pattern, sideways, stepped, type Finder, type FindQuery, type FindStatus } from "./find";

const INLINE = "a,abbr,b,bdi,bdo,cite,code,del,em,font,i,ins,kbd,label,mark,q,s,samp,small,span,strike,strong,sub,sup,time,tt,u,var";
const HIDDEN = ".sr-only,[hidden],svg,script,style,select,textarea,button";

interface Piece { node: Text; at: number }

// The text as it is read: a line for each block, and any other white space
// as the one space it is drawn as.
function readText(root: Element) {
  let text = "";
  const pieces: Piece[] = [];
  let block: Element | null = null;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node) => (node instanceof Element && node.matches(HIDDEN) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  });
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    if (!(node instanceof Text)) {
      if (node.nodeName === "BR") text += "\n";
      continue;
    }
    let within = node.parentElement!;
    while (within !== root && within.matches(INLINE)) within = within.parentElement!;
    if (block && within !== block) text += "\n";
    block = within;
    pieces.push({ node, at: text.length });
    text += node.data.replace(/\s/g, " ");
  }
  return { text, pieces };
}

function rangeOf(pieces: Piece[], from: number, to: number) {
  const range = document.createRange();
  // The last piece that starts at or before `at`.
  const piece = (at: number) => {
    let low = 0, high = pieces.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (pieces[middle].at <= at) low = middle; else high = middle - 1;
    }
    return pieces[low];
  };
  const first = piece(from), last = piece(to - 1);
  range.setStart(first.node, from - first.at);
  range.setEnd(last.node, to - last.at);
  return range;
}

// Finds in the read text at `root`, starting at the first match below `top`
// in the window. The matches are drawn with the CSS Custom Highlight API,
// which leaves the text alone; a browser without it still goes to them.
export function readFinder(root: HTMLElement, top: () => number): Finder {
  const highlights = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
  const Made = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
  let report: ((status: FindStatus) => void) | undefined;
  let query: FindQuery | null = null;
  let matches: { from: number; range: Range }[] = [];
  let at = -1;
  let anchor: number | null = null;

  function show() {
    if (highlights && Made) {
      if (matches.length) {
        highlights.set("find-hit", new Made(...matches.filter((_, i) => i !== at).map((m) => m.range)));
        highlights.set("find-now", new Made(matches[at].range));
      } else {
        highlights.delete("find-hit");
        highlights.delete("find-now");
      }
    }
    if (query) report?.({ count: matches.length, now: at + 1, fixed: false });
  }
  function look() {
    const find = pattern(query);
    matches = [];
    if (find) {
      const { text, pieces } = readText(root);
      matches = [...occurrences(text, find)].map(([from, to]) => ({ from, range: rangeOf(pieces, from, to) }));
    }
    if (matches.length && anchor == null) {
      const edge = top();
      anchor = (matches.find((m) => m.range.getBoundingClientRect().bottom > edge) ?? matches[0]).from;
    }
    at = indexAt(matches, anchor ?? 0);
    show();
  }
  // The note's text drawn anew after a sync, or a link's name that arrived.
  let queued = false;
  const watching = new MutationObserver(() => {
    if (queued || !query) return;
    queued = true;
    queueMicrotask(() => { queued = false; look(); });
  });
  watching.observe(root, { subtree: true, childList: true, characterData: true });

  return {
    watch(fn) { report = fn; },
    search(next) { query = next; look(); },
    step(by) {
      if (!matches.length) return;
      at = stepped(at, by, matches.length);
      anchor = matches[at].from;
      show();
    },
    rect() {
      const range = matches[at]?.range;
      const el = range?.startContainer.parentElement;
      if (!range || !el) return null;
      for (let fold = el.closest("details:not([open])"); fold; fold = fold.closest("details:not([open])")) fold.setAttribute("open", "");
      return sideways(el, () => range.getBoundingClientRect());
    },
    selected() {
      const selection = getSelection();
      return selection && root.contains(selection.anchorNode) ? selection.toString() : "";
    },
    focus() {
      root.tabIndex = -1;
      root.focus({ preventScroll: true });
    },
    stop() {
      watching.disconnect();
      query = null;
      matches = [];
      show();
    }
  };
}
