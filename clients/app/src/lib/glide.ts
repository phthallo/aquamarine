// Scrolls a container to an element on a critically damped spring: quick to
// start, soft to land, no overshoot. A new jump while one is in flight keeps
// the speed the page already has, so the page never lurches. The person
// scrolling takes over at once.

const OMEGA = 11;

interface Flight { pos: number; vel: number; to: number; last: number; frame: number; stop: () => void }

const flights = new WeakMap<Element, Flight>();

export function scroller(el: Element): Element {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if ((y === "auto" || y === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return document.scrollingElement ?? document.documentElement;
}

export function glideTo(el: Element, block: "start" | "center" = "start") {
  const box = scroller(el);
  const top = el.getBoundingClientRect().top - (box === document.scrollingElement ? 0 : box.getBoundingClientRect().top);
  const offset = block === "center" ? (box.clientHeight - el.getBoundingClientRect().height) / 2 : 0;
  const to = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, box.scrollTop + top - offset));
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) { box.scrollTop = to; return; }

  const flight = flights.get(box);
  if (flight) { flight.to = to; return; }

  const f: Flight = { pos: box.scrollTop, vel: 0, to, last: performance.now(), frame: 0, stop: () => {} };
  const cancel = () => f.stop();
  f.stop = () => {
    cancelAnimationFrame(f.frame);
    flights.delete(box);
    box.removeEventListener("wheel", cancel);
    box.removeEventListener("touchstart", cancel);
    window.removeEventListener("keydown", cancel, true);
  };
  box.addEventListener("wheel", cancel, { passive: true });
  box.addEventListener("touchstart", cancel, { passive: true });
  window.addEventListener("keydown", cancel, true);
  flights.set(box, f);

  const step = (now: number) => {
    const dt = Math.min(0.032, (now - f.last) / 1000);
    f.last = now;
    const accel = -2 * OMEGA * f.vel - OMEGA * OMEGA * (f.pos - f.to);
    f.vel += accel * dt;
    f.pos += f.vel * dt;
    if (Math.abs(f.pos - f.to) < 0.5 && Math.abs(f.vel) < 4) {
      box.scrollTop = f.to;
      f.stop();
      return;
    }
    box.scrollTop = f.pos;
    f.frame = requestAnimationFrame(step);
  };
  f.frame = requestAnimationFrame(step);
}
