import { createEffect, createSignal, For, Index, on, onCleanup, onMount, Show } from "solid-js";
import { Button } from "~/ui/button";
import { Switch, SwitchControl, SwitchLabel, SwitchThumb } from "~/ui/switch";
import { pictureLines, type SimulationPicture } from "../drawing/read";
import { allowAgain, canSimulate, Simulation as Run, stopFor, stoppedWith } from "../drawing/simulation";
import { einkOn, onDisplayChange } from "../eink";
import { inDemo } from "../extensions/hosts";
import type { Store } from "../store";
import type { SimulationPart } from "../types";
import { Slider, Stopped, withUnit } from "./drawing";

const reading = (part: SimulationPart, n: number, value: number | null) => `${part.readings[n]!.label}: ${value === null ? "–" : withUnit(value, part.readings[n]!.unit)}`;

// A simulation stands still until Play is pressed. Where its code can't run,
// or broke a limit, its text version stands in its place.
export function Simulation(props: { store?: Store | undefined; part: SimulationPart }) {
  const { part } = props;
  const [stopped, setStopped] = createSignal(stoppedWith(part));
  const Words = (own: { more?: string[] }) => <p class="drawing-text" dir="auto">{[...pictureLines(part), ...(own.more ?? [])].join("\n")}</p>;
  return (
    <Show when={canSimulate() && !(props.store && inDemo(props.store))} fallback={<Words />}>
      <Show when={!stopped()} fallback={<><Stopped again={() => { allowAgain(part); setStopped(undefined); }} /><Words more={stopped() ?? []} /></>}>
        <Live part={part} stopped={(lines) => { stopFor(part, lines); setStopped(lines); }} />
      </Show>
    </Show>
  );
}

const inside = (percent: number) => percent >= 0 && percent <= 100;
// An arrow key moves a shape by this part of the frame.
const NUDGE = 1 / 40;
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

function Live(props: { part: SimulationPart; stopped: (lines: string[]) => void }) {
  const { part } = props;
  const { x: across, y: up } = part;
  const [inputs, setInputs] = createSignal<Record<string, number>>(Object.fromEntries([...part.sliders.map((s) => [s.name, s.value]), ...part.switches.map((s) => [s.name, s.on ? 1 : 0])]));
  const [picture, setPicture] = createSignal<SimulationPicture>({ paths: [], texts: [], grips: [], readings: part.readings.map(() => null) });
  const [playing, setPlaying] = createSignal(false);
  // It has run, or something was moved: there is something to start again, and
  // its readings are read out when they stand.
  const [moved, setMoved] = createSignal(false);
  const [eink, setEink] = createSignal(einkOn());
  onCleanup(onDisplayChange(() => setEink(einkOn())));
  const says = () => part.readings.map((_, n) => reading(part, n, picture().readings[n] ?? null));
  let box!: HTMLDivElement, play: HTMLButtonElement | undefined;

  const run = new Run(part, inputs(), { picture: setPicture, paused: () => setPlaying(false), stopped: () => props.stopped(says()) });
  onCleanup(() => run.end());
  onMount(() => {
    let near = false;
    const look = () => run.see(near && !document.hidden);
    const inView = new IntersectionObserver((seen) => { near = seen.at(-1)!.isIntersecting; look(); });
    inView.observe(box);
    document.addEventListener("visibilitychange", look);
    onCleanup(() => { inView.disconnect(); document.removeEventListener("visibilitychange", look); });
  });

  const set = (name: string, value: number) => run.set(setInputs({ ...inputs(), [name]: value }));
  const go = (on: boolean) => {
    setPlaying(on);
    if (on) { setMoved(true); run.play(); } else run.pause();
  };
  const again = () => {
    run.restart();
    setMoved(playing());
    if (!moved()) play?.focus();
  };
  // E-ink can't show it move: it stays at its start, and the controls draw that anew.
  createEffect(on(eink, (still) => { if (still && moved()) { go(false); run.restart(); setMoved(false); } }));

  const pull = (name: string, x: number, y: number) => {
    setMoved(true);
    run.drag(name, Math.min(across.max, Math.max(across.min, x)), Math.min(up.max, Math.max(up.min, y)));
  };
  const Grip = (own: { grip: SimulationPicture["grips"][number] }) => {
    // From the middle of the shape to where it was taken.
    let off: [number, number] | null = null;
    const at = (e: PointerEvent): [number, number] => {
      const r = box.getBoundingClientRect();
      return [across.min + ((e.clientX - r.x) / r.width) * (across.max - across.min), up.max - ((e.clientY - r.y) / r.height) * (up.max - up.min)];
    };
    const drop = () => { if (off) { off = null; run.hold(false); } };
    onCleanup(drop);
    return (
      <button type="button" class="sim-grip" aria-label={`Move ${own.grip.name}`.trim()} style={{ left: `${own.grip.left}%`, top: `${own.grip.top}%` }}
        onPointerDown={(e) => {
          if (e.button) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const [x, y] = at(e);
          off = [own.grip.x - x, own.grip.y - y];
          run.hold(true);
        }}
        onPointerMove={(e) => { if (off) { const [x, y] = at(e); pull(own.grip.name, x + off[0], y + off[1]); } }}
        onPointerUp={drop} onLostPointerCapture={drop}
        onKeyDown={(e) => {
          const way = e.ctrlKey || e.metaKey || e.altKey ? undefined : ARROWS[e.key];
          if (!way) return;
          e.preventDefault();
          e.stopPropagation();
          pull(own.grip.name, own.grip.x + way[0] * NUDGE * (across.max - across.min), own.grip.y + way[1] * NUDGE * (up.max - up.min));
        }} />
    );
  };
  // Half of them on each side of Play.
  const Reads = (own: { from: number; to: number }) => (
    <p aria-hidden="true"><For each={part.readings.slice(own.from, own.to)}>{(r, n) => {
      const value = () => picture().readings[own.from + n()] ?? null;
      return <span class="sim-read" dir="auto">{r.label}: <b>{value() === null ? "–" : withUnit(value()!, r.unit)}</b></span>;
    }}</For></p>
  );
  const half = Math.ceil(part.readings.length / 2);
  return (
    <>
      <div class="sr-only"><For each={pictureLines(part)}>{(line) => <p>{line}</p>}</For><p aria-live={moved() ? "polite" : "off"}>{playing() ? "" : says().join(", ")}</p></div>
      <div class="simulation">
        <div class="sim-picture" ref={box} style={{ "--shape": (across.max - across.min) / (up.max - up.min) }}>
          <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true"><Index each={picture().paths}>{(path) => (
            <path d={path().d} data-colour={path().colour} data-fill={path().fill ? "" : undefined} stroke-width={path().width} />
          )}</Index></svg>
          <Index each={picture().texts}>{(text) => (
            <Show when={inside(text().x) && inside(text().y)}>
              <div class="sim-label" aria-hidden="true" data-grey={text().grey ? "" : undefined}
                style={{ [text().x > 50 ? "right" : "left"]: 0, "min-width": `${2 * Math.min(text().x, 100 - text().x)}%`, top: `clamp(9px, ${text().y}%, 100% - 9px)` }}>
                <span dir="auto">{text().text}</span>
              </div>
            </Show>
          )}</Index>
          <Show when={!eink()}><Index each={picture().grips}>{(grip) => <Grip grip={grip()} />}</Index></Show>
        </div>
        <Show when={!eink() || part.readings.length}>
          <div class="sim-bar">
            <Reads from={0} to={half} />
            <div class="sim-play"><Show when={!eink()}>
              <Button ref={(el: HTMLButtonElement) => { play = el; }} variant="outline" size="sm" onClick={() => go(!playing())}>{playing() ? "Pause" : "Play"}</Button>
              <Show when={moved()}><Button variant="ghost" size="sm" onClick={again}>Start again</Button></Show>
            </Show></div>
            <Reads from={half} to={part.readings.length} />
          </div>
        </Show>
        <Show when={part.sliders.length || part.switches.length}>
          <div class="sim-controls">
            <For each={part.sliders}>{(slider) => <Slider slider={slider} value={inputs()[slider.name]!} reads="" set={(value) => set(slider.name, value)} />}</For>
            <For each={part.switches}>{(one) => (
              <Switch class="sim-switch" checked={inputs()[one.name] === 1} onChange={(on: boolean) => set(one.name, on ? 1 : 0)}>
                <SwitchLabel class="font-normal"><span dir="auto">{one.label}</span></SwitchLabel>
                <SwitchControl size="sm"><SwitchThumb /></SwitchControl>
              </Switch>
            )}</For>
          </div>
        </Show>
      </div>
    </>
  );
}
