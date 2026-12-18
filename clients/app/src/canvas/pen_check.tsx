// A full-screen pen diagnostic, opened from Settings › E-ink display on a
// Supernote. It draws where the page says the pen is, beside fixed targets,
// and lists what the page knows about the pen and the screen, so an offset
// between the nib, the firmware's line and the page's coordinates can be read
// off the device. Lazy-loaded with its CSS.

import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { Button } from "~/ui/button";
import { FirmwareInk, firmwareInkExists } from "./firmware_ink";
import { onPenLog, penLog, penSummary, type PenPress } from "./pen_log";
import "../styles/pen_check.css";

// Rings around each target, in CSS pixels.
const RINGS = [5, 10, 20];
// A press this close to a target is measured against it.
const REACH = 60;
// Targets sit this far in from the corners.
const INSET = 60;
// Points kept in the trail before the oldest strokes go.
const MAX_POINTS = 4000;
// The trail's width, and the firmware's line's, in CSS pixels.
const TRAIL_PX = 1.5;

type Row = [string, string];
const n = (v: number | undefined, digits = 1) => (v === undefined || Number.isNaN(v) ? "–" : String(Math.round(v * 10 ** digits) / 10 ** digits));
const pair = (a: number | undefined, b: number | undefined, digits = 1) => `${n(a, digits)}, ${n(b, digits)}`;

interface Seen {
  type: string;
  event: string;
  pressure: number;
  tiltX: number;
  tiltY: number;
  altitude?: number;
  azimuth?: number;
  width: number;
  height: number;
  buttons: number;
  client: [number, number];
  screen: [number, number];
  offset: [number, number];
}

interface AndroidPen { action: string; x: number; y: number; rawX: number; rawY: number }
interface AndroidInfo {
  density?: number;
  pen?: AndroidPen | null;
  down?: AndroidPen | null;
  webView?: { x: number; y: number; width: number; height: number };
  contentPadding?: string;
  ime?: string;
  systemBars?: string;
  displayCutout?: string;
  firmware?: Record<string, string | boolean>;
  error?: string;
}

// What Android itself saw, beside what the page saw: Android's pen position
// in pixels over its density should equal clientX, Y plus the WebView's place.
// Presses are compared, as the latest move Android saw is ahead of the page's.
// Pen presses on canvases since the app started (./pen_log.ts), newest first.
const SHOWN_PRESSES = 12;
function canvasRows(list: readonly PenPress[]): Row[] {
  if (!list.length) return [["Canvas pen presses", "none yet"]];
  return [
    ["Canvas pen presses", penSummary(list)],
    ...list.slice(-SHOWN_PRESSES).reverse().map((p, i): Row => [
      i ? "" : "Latest first",
      `${p.end ?? "drawing"} · ${p.samples} points from ${p.moves} moves · ${p.ms} ms${p.firmwareOff ? " · firmware off" : ""}`
    ])
  ];
}

function androidRows(info: AndroidInfo | null, pageDown: [number, number] | null): Row[] {
  if (!info) return [];
  const rows: Row[] = [];
  const d = info.density;
  const w = info.webView;
  const css = (p: AndroidPen) => [(p.rawX - (w?.x ?? 0)) / d!, (p.rawY - (w?.y ?? 0)) / d!] as const;
  rows.push(["Android density", n(d, 3)]);
  if (w) rows.push(["WebView on screen", `${w.x}, ${w.y}, ${w.width} × ${w.height} px`]);
  if (info.pen && d) rows.push(["Android pen ÷ density", `${pair(...css(info.pen))} (${info.pen.action.replace("ACTION_", "").toLowerCase()})`]);
  if (info.down && d && pageDown) {
    const [x, y] = css(info.down);
    rows.push(["Press: page minus Android", pair(pageDown[0] - x, pageDown[1] - y)]);
  }
  for (const [k, label] of [["contentPadding", "Content padding"], ["ime", "Inset ime"], ["systemBars", "Inset systemBars"], ["displayCutout", "Inset displayCutout"]] as const) {
    if (info[k] !== undefined) rows.push([label, String(info[k])]);
  }
  for (const [k, v] of Object.entries(info.firmware ?? {})) rows.push([`Firmware ${k}`, String(v)]);
  if (info.error) rows.push(["Android error", info.error]);
  return rows;
}

function targets(w: number, h: number): [number, number][] {
  return [[w / 2, h / 2], [INSET, INSET], [w - INSET, INSET], [INSET, h - INSET], [w - INSET, h - INSET]];
}

export function PenCheck(props: { onClose: () => void }) {
  let layer!: HTMLDivElement;
  let trail!: SVGPathElement;
  let probe!: HTMLDivElement;
  const bridge = window.aquamarineAndroid;
  const hasFirmware = !!bridge && firmwareInkExists(bridge);
  const ink = new FirmwareInk(bridge ?? {});
  const [size, setSize] = createSignal({ w: window.innerWidth, h: window.innerHeight });
  const [at, setAt] = createSignal<[number, number] | null>(null);
  const [seen, setSeen] = createSignal<Seen | null>(null);
  const [fromTarget, setFromTarget] = createSignal<[number, number] | null>(null);
  const [touchMax, setTouchMax] = createSignal<[number, number]>([0, 0]);
  const [screenRows, setScreenRows] = createSignal<Row[]>([]);
  const [firmware, setFirmware] = createSignal(false);
  const [android, setAndroid] = createSignal<AndroidInfo | null>(null);
  const [presses, setPresses] = createSignal([...penLog()]);
  onCleanup(onPenLog(() => setPresses([...penLog()])));
  const [penDown, setPenDown] = createSignal<[number, number] | null>(null);
  const readAndroid = () => {
    if (!bridge?.penDiagnostics) return;
    try { setAndroid(JSON.parse(bridge.penDiagnostics()) as AndroidInfo); } catch (e) { setAndroid({ error: String(e) }); }
  };

  let d = "";
  let points = 0;
  let pressed: number | null = null;
  let frame = 0;
  let latest: PointerEvent | null = null;

  const measure = () => {
    setSize({ w: window.innerWidth, h: window.innerHeight });
    readAndroid();
    const vv = window.visualViewport;
    const el = document.documentElement;
    const pad = getComputedStyle(probe);
    const app = document.getElementById("app")?.getBoundingClientRect().top;
    setScreenRows([
      ["devicePixelRatio", n(window.devicePixelRatio, 3)],
      ["visualViewport left, top", vv ? pair(vv.offsetLeft, vv.offsetTop) : "–"],
      ["visualViewport scale", vv ? n(vv.scale, 3) : "–"],
      ["visualViewport size", vv ? `${n(vv.width)} × ${n(vv.height)}` : "–"],
      ["innerWidth × innerHeight", `${window.innerWidth} × ${window.innerHeight}`],
      ["clientWidth × clientHeight", `${el.clientWidth} × ${el.clientHeight}`],
      ["screen", `${window.screen.width} × ${window.screen.height}`],
      ["Computed zoom of html, body", `${getComputedStyle(el).zoom || "–"}, ${getComputedStyle(document.body).zoom || "–"}`],
      ["Top of html, #app, this layer", `${n(el.getBoundingClientRect().top)}, ${n(app)}, ${n(layer.getBoundingClientRect().top)}`],
      ["Safe area top, right, bottom, left", [pad.paddingTop, pad.paddingRight, pad.paddingBottom, pad.paddingLeft].map((p) => parseFloat(p) || 0).join(", ")]
    ]);
  };

  const show = () => {
    frame = 0;
    const e = latest;
    if (!e) return;
    const p = e as PointerEvent & { altitudeAngle?: number; azimuthAngle?: number };
    setAt([e.clientX, e.clientY]);
    if (e.pointerType === "pen") readAndroid();
    setSeen({
      type: e.pointerType,
      event: e.type,
      pressure: e.pressure,
      tiltX: e.tiltX,
      tiltY: e.tiltY,
      altitude: p.altitudeAngle,
      azimuth: p.azimuthAngle,
      width: e.width,
      height: e.height,
      buttons: e.buttons,
      client: [e.clientX, e.clientY],
      screen: [e.screenX, e.screenY],
      offset: [e.offsetX, e.offsetY]
    });
  };

  const add = (x: number, y: number, start: boolean) => {
    if (points >= MAX_POINTS) { d = ""; points = 0; }
    const r = (v: number) => Math.round(v * 10) / 10;
    d += start ? `M${r(x)},${r(y)}m-1.5,0a1.5,1.5 0 1 0 3,0a1.5,1.5 0 1 0 -3,0m1.5,0` : `L${r(x)},${r(y)}`;
    points++;
  };

  const onButton = (e: Event) => e.target instanceof Element && !!e.target.closest("button, .pen-check-bar");

  function event(e: PointerEvent) {
    latest = e;
    frame ||= requestAnimationFrame(show);
    if (e.pointerType === "touch") {
      const [w, h] = touchMax();
      if (e.width > w || e.height > h) setTouchMax([Math.max(w, e.width), Math.max(h, e.height)]);
    }
    if (e.type === "pointerdown" && e.pointerType === "pen") {
      ink.pressed();
      setPenDown([e.clientX, e.clientY]);
    }
    if (e.type === "pointerdown" && !onButton(e)) {
      e.preventDefault();
      pressed = e.pointerId;
      layer.setPointerCapture?.(e.pointerId);
      const near = targets(size().w, size().h).map(([x, y]) => [e.clientX - x, e.clientY - y] as [number, number]).sort((a, b) => Math.hypot(...a) - Math.hypot(...b))[0];
      setFromTarget(near && Math.hypot(...near) <= REACH ? near : null);
      add(e.clientX, e.clientY, true);
      trail.setAttribute("d", d);
    } else if (e.type === "pointermove" && pressed === e.pointerId) {
      const all = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
      for (const c of all.length ? all : [e]) add(c.clientX, c.clientY, false);
      trail.setAttribute("d", d);
    } else if ((e.type === "pointerup" || e.type === "pointercancel") && pressed === e.pointerId) {
      pressed = null;
    }
  }

  const TYPES = ["pointerover", "pointerenter", "pointermove", "pointerdown", "pointerup", "pointerout", "pointerleave", "pointercancel"] as const;

  function setInk(on: boolean) {
    if (on) ink.set(true, TRAIL_PX * devicePixelRatio, 0);
    else {
      // The firmware clears only while the ink is on (FirmwareInk.kt).
      ink.clear();
      ink.dispose();
    }
    setFirmware(on);
  }

  function clear() {
    d = "";
    points = 0;
    trail.removeAttribute("d");
    setFromTarget(null);
    setTouchMax([0, 0]);
    ink.clear();
  }

  onMount(() => {
    for (const t of TYPES) layer.addEventListener(t, event);
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("scroll", measure);
    measure();
    onCleanup(() => {
      for (const t of TYPES) layer.removeEventListener(t, event);
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("scroll", measure);
      if (frame) cancelAnimationFrame(frame);
      if (firmware()) setInk(false);
    });
  });

  const penRows = (): Row[] => {
    const s = seen();
    if (!s) return [["Pointer", "Hover or press the pen"]];
    return [
      ["Pointer", `${s.type}, ${s.event.replace("pointer", "")}`],
      ["Pressure", n(s.pressure, 3)],
      ["Tilt x, y", pair(s.tiltX, s.tiltY, 0)],
      ["Altitude, azimuth", pair(s.altitude, s.azimuth, 2)],
      ["Width × height", `${n(s.width)} × ${n(s.height)}`],
      ["Buttons", String(s.buttons)],
      ["clientX, Y", pair(...s.client)],
      ["screenX, Y", pair(...s.screen)],
      ["offsetX, Y", pair(...s.offset)],
      ["Off target x, y",fromTarget() ? pair(...fromTarget()!) : "–"],
      ["Largest touch", `${n(touchMax()[0])} × ${n(touchMax()[1])}`]
    ];
  };

  return (
    <Portal>
      <div ref={layer} class="pen-check" role="dialog" aria-label="Pen check">
        <div ref={probe} class="pen-check-probe" aria-hidden="true" />
        <svg class="pen-check-draw" aria-hidden="true">
          <For each={targets(size().w, size().h)}>
            {([x, y]) => (
              <g class="pen-check-target">
                <For each={RINGS}>{(r) => <circle cx={x} cy={y} r={r} />}</For>
                <line x1={x - 24} x2={x + 24} y1={y} y2={y} />
                <line x1={x} x2={x} y1={y - 24} y2={y + 24} />
              </g>
            )}
          </For>
          <path ref={trail} class="pen-check-trail" />
          <Show when={at()}>
            {(p) => (
              <g class="pen-check-cross">
                <line x1={0} x2={size().w} y1={p()[1]} y2={p()[1]} />
                <line x1={p()[0]} x2={p()[0]} y1={0} y2={size().h} />
                <circle cx={p()[0]} cy={p()[1]} r={6} />
              </g>
            )}
          </Show>
        </svg>
        <dl class="pen-check-readout">
          <For each={[...penRows(), ...androidRows(android(), penDown()), ...screenRows(), ...canvasRows(presses())]}>{([k, v]) => <><dt>{k}</dt><dd>{v}</dd></>}</For>
        </dl>
        <div class="pen-check-bar">
          <Show when={hasFirmware}>
            <Button size="sm" variant={firmware() ? "default" : "outline"} aria-pressed={firmware()} onClick={() => setInk(!firmware())}>Supernote ink</Button>
          </Show>
          <Button size="sm" variant="outline" onClick={clear}>Clear</Button>
          <Button size="sm" variant="outline" onClick={() => { if (firmware()) setInk(false); props.onClose(); }}>Close</Button>
        </div>
      </div>
    </Portal>
  );
}
