// Pans and zooms a published canvas by moving its SVG's viewBox: drag or
// scroll to pan, pinch or Ctrl+scroll to zoom, and with focus the arrow
// keys, + and -, and 0 or the Fit button to fit again. Without it the canvas
// still fits.
for (const svg of document.querySelectorAll("svg[data-canvas]")) {
  const b = svg.viewBox.baseVal;
  const fit = [b.x, b.y, b.width, b.height];
  let [x, y, w, h] = fit;
  const set = () => svg.setAttribute("viewBox", `${x} ${y} ${w} ${h}`);
  // On a narrow screen a fitted canvas shrinks 14 px card text below 14 px,
  // so it opens at full size from the top-left of the content instead.
  const box = svg.getBoundingClientRect();
  if (box.width < 720 && box.width < fit[2]) {
    w = box.width;
    h = box.height;
    set();
  }
  const button = document.createElement("button");
  button.type = "button";
  button.className = "published-canvas-fit";
  button.textContent = "Fit";
  button.addEventListener("click", () => { [x, y, w, h] = fit; set(); });
  svg.after(button);
  const toCanvas = (cx, cy) => new DOMPoint(cx, cy).matrixTransform(svg.getScreenCTM().inverse());
  const zoom = (k, cx, cy) => {
    k = Math.min(Math.max(w * k, fit[2] / 20), fit[2] * 4) / w;
    const p = toCanvas(cx, cy);
    x = p.x - (p.x - x) * k;
    y = p.y - (p.y - y) * k;
    w *= k;
    h *= k;
    set();
  };
  const pan = (dx, dy) => {
    const a = toCanvas(0, 0), c = toCanvas(dx, dy);
    x -= c.x - a.x;
    y -= c.y - a.y;
    set();
  };
  const middle = () => { const r = svg.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  svg.classList.add("live");
  svg.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) zoom(Math.exp(e.deltaY * 0.01), e.clientX, e.clientY);
    else pan(-e.deltaX, -e.deltaY);
  }, { passive: false });
  const down = new Map();
  let moved = false;
  let spread = 0;
  const gap = () => { const [p, q] = [...down.values()]; return Math.hypot(p[0] - q[0], p[1] - q[1]); };
  svg.addEventListener("pointerdown", (e) => {
    down.set(e.pointerId, [e.clientX, e.clientY]);
    if (down.size === 1) moved = false;
    if (down.size === 2) spread = gap();
  });
  svg.addEventListener("pointermove", (e) => {
    const last = down.get(e.pointerId);
    if (!last) return;
    const dx = e.clientX - last[0], dy = e.clientY - last[1];
    // A press that stays within 4 px is a click, which links keep.
    if (!moved && Math.hypot(dx, dy) < 4) return;
    if (!moved) { moved = true; svg.setPointerCapture(e.pointerId); }
    down.set(e.pointerId, [e.clientX, e.clientY]);
    if (down.size === 1) pan(dx, dy);
    else if (down.size === 2) {
      const now = gap(), [p, q] = [...down.values()];
      if (now) zoom(spread / now, (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
      spread = now;
    }
  });
  const up = (e) => { down.delete(e.pointerId); if (down.size === 2) spread = gap(); };
  svg.addEventListener("pointerup", up);
  svg.addEventListener("pointercancel", up);
  svg.addEventListener("click", (e) => { if (moved) { e.preventDefault(); e.stopPropagation(); } }, true);
  svg.addEventListener("keydown", (e) => {
    const step = 40;
    const keys = { ArrowLeft: () => pan(step, 0), ArrowRight: () => pan(-step, 0), ArrowUp: () => pan(0, step), ArrowDown: () => pan(0, -step),
      "+": () => zoom(0.8, ...middle()), "=": () => zoom(0.8, ...middle()), "-": () => zoom(1.25, ...middle()), "0": () => { [x, y, w, h] = fit; set(); } };
    if (e.ctrlKey || e.metaKey || e.altKey || !keys[e.key]) return;
    e.preventDefault();
    keys[e.key]();
  });
}
