// The code fence that keeps a drawing in a note. Small, as the editor loads it
// for every note; what is in it is read by note_text.ts.
export const DRAWING = "drawing";

// Whether a fence holds a drawing, by its first line, "timeline: title".
// Whether the rest can be read is known once the drawing's code has loaded.
export const isDrawing = (info: string, text: string) => info.trim() === DRAWING && /^[a-z]+: \S/.test(text);

export function drawingBlock(text: string) {
  const fence = "`".repeat(Math.max(3, ...(text.match(/`{3,}/g) ?? []).map((run) => run.length + 1)));
  return `${fence}${DRAWING}\n${text}\n${fence}`;
}

// `body` with `block` at its end, a blank line before it. `open` closes the
// code that `body` ends in (openFence).
export function withBlock(body: string, block: string, open: string) {
  if (open) body += `${body.endsWith("\n") ? "" : "\n"}${open}\n`;
  const gap = !body || /(^|\n)\n$/.test(body) ? "" : body.endsWith("\n") ? "\n" : "\n\n";
  return `${body}${gap}${block}\n`;
}

// `body` without the last `block` that has its lines to itself, or null.
export function withoutBlock(body: string, block: string) {
  for (let at = body.lastIndexOf(block); at >= 0; at = at ? body.lastIndexOf(block, at - 1) : -1) {
    const before = body.slice(0, at), after = body.slice(at + block.length);
    if (/(^|\n)$/.test(before) && /^(\n|$)/.test(after)) {
      // The blank line that came with it goes too, and no other.
      if (!before) return after.replace(/^\n+/, "");
      return after.trim() ? before.replace(/\n\n$/, "") + after : before.replace(/\n\n$/, "\n");
    }
  }
  return null;
}
