import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Button } from "~/ui/button";
import { TextField, TextFieldInput, TextFieldLabel } from "~/ui/text-field";
import { Row } from "./row";
import "../../styles/device_probe.css";

// What this browser or WebView reports about its screen, input and CSS, for
// telling what a device (an e-ink reader, say) can run before building for it.

const MEDIA: [feature: string, values: string[]][] = [
  ["hover", ["none", "hover"]],
  ["any-hover", ["none", "hover"]],
  ["pointer", ["none", "coarse", "fine"]],
  ["any-pointer", ["none", "coarse", "fine"]],
  ["update", ["none", "slow", "fast"]],
  ["prefers-reduced-motion", ["no-preference", "reduce"]]
];

const SUPPORTS: [label: string, test: () => boolean][] = [
  ["color-mix()", () => CSS.supports("color", "color-mix(in srgb, red, blue)")],
  ["selector(:has(a))", () => CSS.supports("selector(:has(a))")],
  ["container-type: inline-size", () => CSS.supports("container-type", "inline-size")]
];

function media(feature: string, values: string[]) {
  const on = values.filter((v) => matchMedia(`(${feature}: ${v})`).matches);
  return on.length ? on.join(", ") : "not reported";
}

// The bits per pixel of a monochrome screen, 0 for a colour one.
function monochrome() {
  if (!matchMedia("(monochrome)").matches) return "0";
  for (let bits = 1; bits <= 16; bits++) if (matchMedia(`(monochrome: ${bits})`).matches) return String(bits);
  return "yes";
}

function androidDevice(): [string, string][] {
  const json = window.aquamarineAndroid?.deviceInfo?.();
  if (!json) return [];
  try {
    return Object.entries(JSON.parse(json) as Record<string, unknown>).map(([k, v]) => [k, String(v)]);
  } catch {
    return [["deviceInfo", json]];
  }
}

function readings(): [string, string][] {
  const chrome = /Chrome\/(\d+)/.exec(navigator.userAgent)?.[1];
  return [
    ["User agent", navigator.userAgent],
    ["Chromium", chrome ?? "not Chromium"],
    ["devicePixelRatio", String(window.devicePixelRatio)],
    ["Window", `${window.innerWidth} × ${window.innerHeight}`],
    ...MEDIA.map(([f, values]): [string, string] => [f, media(f, values)]),
    ["monochrome", monochrome()],
    ...SUPPORTS.map(([label, test]): [string, string] => [label, test() ? "yes" : "no"]),
    ...androidDevice()
  ];
}

const LOG_LINES = 8;

// Draws what the pen or finger does and lists the events it sends, so a
// device's pen type, pressure and buttons can be read off.
function PenTest() {
  const [log, setLog] = createSignal<string[]>([]);
  let canvas!: HTMLCanvasElement;
  let last: { x: number; y: number } | null = null;
  const line = (e: PointerEvent, extra = "") =>
    `${e.type.replace("pointer", "")} ${e.pointerType} pressure ${e.pressure.toFixed(2)} buttons ${e.buttons}${extra}`;
  const push = (text: string, replaceMove = false) =>
    setLog((l) => {
      const keep = replaceMove && l[l.length - 1]?.startsWith("move ") ? l.slice(0, -1) : l;
      return [...keep, text].slice(-LOG_LINES);
    });
  const point = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  function draw(e: PointerEvent) {
    const ctx = canvas.getContext("2d");
    if (!ctx || !last) return;
    const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
    ctx.strokeStyle = getComputedStyle(canvas).color;
    ctx.lineCap = "round";
    for (const ev of events.length ? events : [e]) {
      const p = point(ev);
      ctx.lineWidth = 1 + 3 * (ev.pressure || 0.5);
      ctx.beginPath();
      ctx.moveTo(last.x, last.y);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      last = p;
    }
    push(line(e, ` coalesced ${events.length}`), true);
  }
  function resize() {
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.round(r.width * devicePixelRatio);
    canvas.height = Math.round(r.height * devicePixelRatio);
    canvas.getContext("2d")?.scale(devicePixelRatio, devicePixelRatio);
  }
  onMount(() => {
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    onCleanup(() => observer.disconnect());
  });
  return (
    <>
      <Row label="Pen test" hint="Draw here with the pen or a finger.">
        <Button size="sm" variant="outline" onClick={() => { setLog([]); resize(); }}>Clear</Button>
      </Row>
      <canvas
        ref={canvas}
        class="pen-test"
        role="img"
        aria-label="Pen test area"
        onPointerDown={(e) => { canvas.setPointerCapture(e.pointerId); last = point(e); push(line(e)); }}
        onPointerMove={(e) => { if (last) draw(e); }}
        onPointerUp={(e) => { last = null; push(line(e)); }}
        onPointerCancel={(e) => { last = null; push(line(e)); }}
      />
      <Show when={log().length}>
        <ol class="failure-log" aria-live="off">
          <For each={log()}>{(l) => <li>{l}</li>}</For>
        </ol>
      </Show>
    </>
  );
}

export default function DeviceProbe() {
  const [values, setValues] = createSignal(readings());
  const update = () => setValues(readings());
  onMount(() => {
    window.addEventListener("resize", update);
    onCleanup(() => window.removeEventListener("resize", update));
  });
  return (
    <div class="group about">
      <h2>This device</h2>
      <dl class="device-probe">
        <For each={values()}>{([label, value]) => <><dt>{label}</dt><dd>{value}</dd></>}</For>
      </dl>
      <PenTest />
      <TextField class="handwriting-test">
        <TextFieldLabel>Handwriting test</TextFieldLabel>
        <TextFieldInput type="text" autocomplete="off" />
      </TextField>
    </div>
  );
}
