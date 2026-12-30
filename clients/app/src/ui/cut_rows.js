// Hides the row that the bottom edge of a scrolling pane cuts through, for an
// e-ink display. eink_rows.ts uses it, and an extension's frame gets this
// file's source in front of frame.js, so it must not import anything.

// Taller than this is a group of rows, or one long text, which stays.
var ROW = 120;
// Only a row's padding, not its text, is below the edge.
var SLACK = 4;

// The top of the highest row that crosses `edge`, or null.
function cutRow(el, edge) {
  var top = null;
  for (var child of el.children) {
    var r = child.getBoundingClientRect();
    if (r.height === 0 || r.top >= edge || r.bottom <= edge + SLACK) continue;
    if (getComputedStyle(child).position === "sticky") continue;
    var at = r.height <= ROW ? r.top : cutRow(child, edge);
    if (at != null && (top == null || at < top)) top = at;
  }
  return top;
}

export function fitRows(pane) {
  var hidden = 0;
  if (pane.scrollHeight > pane.clientHeight + 1) {
    var edge = pane.getBoundingClientRect().top + pane.clientTop + pane.clientHeight;
    var top = cutRow(pane, edge);
    // A tile shorter than two rows shows what it can.
    if (top != null && edge - top < pane.clientHeight * 0.6) hidden = Math.ceil(edge - top);
  }
  var clip = hidden ? `inset(0 0 ${hidden}px)` : "";
  if (pane.style.clipPath !== clip) pane.style.clipPath = clip;
}
