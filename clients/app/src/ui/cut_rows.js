// Hides the row that the bottom edge of a scrolling pane cuts through, for an
// e-ink display. eink_rows.ts uses it, and an extension's frame gets this
// file's source in front of frame.js, so it must not import anything.

// Taller than this is a group of rows, or one long text, which is cut between
// its lines.
var ROW = 120;
// Only a row's padding, not its text, is below the edge.
var SLACK = 4;

// The top of the line of text in `el` that crosses `edge`, or null.
function cutLine(el, edge) {
  var range = el.ownerDocument.createRange();
  range.selectNodeContents(el);
  var tops = [...(range.getClientRects?.() ?? [])].filter((r) => r.top < edge && r.bottom > edge + 1).map((r) => r.top);
  return tops.length && !el.firstElementChild ? Math.min(...tops) : null;
}

// The top of the highest row that crosses `edge`, or null.
function cutRow(el, edge) {
  var top = null;
  for (var child of el.children) {
    var r = child.getBoundingClientRect();
    if (r.height === 0 || r.top >= edge || r.bottom <= edge + SLACK) continue;
    if (getComputedStyle(child).position === "sticky") continue;
    var at = r.height <= ROW ? r.top : cutRow(child, edge) ?? cutLine(child, edge);
    if (at != null && (top == null || at < top)) top = at;
  }
  return top;
}

// How many rows of `el` start at `edge` or under it. A heading is none.
export function rowsUnder(el, edge) {
  var n = 0;
  for (var child of el.children) {
    var r = child.getBoundingClientRect();
    if (r.height === 0 || r.bottom <= edge + SLACK || child.matches("h1, h2, h3, h4, h5, h6, hr")) continue;
    // A short list is rows too, not one.
    n += r.height > ROW || child.querySelector("li, tr") ? rowsUnder(child, edge) || (r.top >= edge - 1 ? 1 : 0) : r.top >= edge - 1 ? 1 : 0;
  }
  return n;
}

// `room`: the height kept free at the bottom while rows are left out under it.
// Returns the height to hide, with that room, or 0.
export function cutHeight(pane, room = 0) {
  var hidden = 0;
  if (pane.scrollHeight > pane.clientHeight + 1) {
    var bottom = pane.getBoundingClientRect().top + pane.clientTop + pane.clientHeight;
    var edge = bottom - (pane.scrollTop + pane.clientHeight < pane.scrollHeight - SLACK ? room : 0);
    var top = cutRow(pane, edge) ?? edge;
    // A tile shorter than two rows shows what it can.
    if (bottom - top < pane.clientHeight * 0.6) hidden = Math.ceil(bottom - top);
    else if (room) return cutHeight(pane);
  }
  return hidden;
}

export function fitRows(pane, hidden = cutHeight(pane)) {
  // As the browser writes it back, so that an observer of the style sees a change only once.
  var clip = hidden ? `inset(0px 0px ${hidden}px)` : "";
  if (pane.style.clipPath !== clip) pane.style.clipPath = clip;
}
