import { createEffect, createMemo, createSignal, createUniqueId, ErrorBoundary, For, Index, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import { Check, Minus, Plus, X } from "lucide-solid";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { Tabs } from "~/ui/tabs";
import { TextField, TextFieldInput, TextFieldLabel } from "~/ui/text-field";
import { curvesAt, heightOf, pathOf, sayNumber } from "../drawing/lines";
import { drawingBlock } from "../drawing/block";
import { readNoteText, writeNoteText } from "../drawing/note_text";
import { pictureLines, readPart, type Readable } from "../drawing/read";
import { routed } from "../drawing/route";
import { type Cell, rowsOf } from "../drawing/rows";
import { einkOn, onDisplayChange } from "../eink";
import { hostFor } from "../extensions/hosts";
import { noteTitle } from "../format";
import { attempt, notice } from "../notify";
import { useStore } from "../solid";
import type { Store } from "../store";
import { addToNote } from "./add_to_note";
import { Simulation } from "./simulation";
import type { AiBlock, ComparisonPart, DiagramPart, DrawingPart, EntriesPart, GraphPart, GraphSlider, QuizPart, QuizQuestion } from "../types";
import type { Nav } from "./shell";
import "../styles/drawing.css";

type DrawingBlock = Extract<AiBlock, { type: "drawing" }>;

const KINDS = new Map([["diagram", "Diagram"], ["graph", "Graph"], ["quiz", "Quiz"], ["timeline", "Timeline"], ["comparison", "Comparison"], ["steps", "Steps"], ["simulation", "Simulation"]]);

// What the AI drew, one part at a time. All words in it are the model's, which
// may have read outside text, so they are only ever text nodes.
export function Drawing(props: { store?: Store | undefined; nav?: Pick<Nav, "page"> | undefined; route?: (() => string) | undefined; block: DrawingBlock }) {
  const id = createUniqueId();
  const parts = createMemo(() => (Array.isArray(props.block.parts) ? props.block.parts : []));
  const [at, setAt] = createSignal("0");
  // One that is hidden keeps its answers and sliders, and is made when first shown.
  const [seen, setSeen] = createSignal<ReadonlySet<string>>(new Set(["0"]));
  const show = (tab: string) => { setSeen(new Set([...seen(), tab])); setAt(tab); };
  const tabs = createMemo(() => {
    const names = parts().map((p) => KINDS.get(p.kind) ?? "Text");
    return names.map((name, n) => ({ id: String(n), label: names.filter((other) => other === name).length > 1 ? `${name} ${names.slice(0, n + 1).filter((other) => other === name).length}` : name }));
  });
  return (
    <div class="ai-drawing">
      <Show when={parts().length > 1}><Tabs id={id} label="Drawings" look="text" items={tabs()} value={at()} onChange={show} panel={(tab) => `${id}-panel-${tab}`} /></Show>
      <Index each={parts()}>{(part, n) => (
        <Show when={seen().has(String(n))}>
          <div class="drawing-part" hidden={at() !== String(n)} {...(parts().length > 1 ? { role: "tabpanel", id: `${id}-panel-${n}`, "aria-labelledby": `${id}-${n}` } : {})}>
            <Part store={props.store} nav={props.nav} part={part()} />
            <Show when={props.store}>{(store) => <Keep store={store()} route={props.route} part={part()} />}</Show>
          </div>
        </Show>
      )}</Index>
    </div>
  );
}

// A drawing in a note: `text` is what stands between its fences. Text that
// isn't a drawing this app can read is shown as it is.
export function NoteDrawing(props: { store?: Store | undefined; text: string }) {
  return (
    <Show when={readNoteText(props.text)} keyed fallback={<pre>{props.text}</pre>}>{(read) => (
      <div class="ai-drawing"><Part store={props.store} part={read.part} kept unsaid={!read.sourced} /></div>
    )}</Show>
  );
}

// Puts the part in a note, where it goes on working.
function Keep(props: { store: Store; route?: (() => string) | undefined; part: DrawingPart }) {
  const text = createMemo(() => writeNoteText(props.part));
  const [state, setState] = createSignal<"" | "adding" | "added">("");
  let button!: HTMLButtonElement;
  const add = async () => {
    if (state()) return;
    setState("adding");
    let added = false;
    await attempt(async () => { added = await addToNote(props.store, props.route?.() ?? "", drawingBlock(text()!), (now) => {
      setState(now ? "added" : "");
      // The notice's Undo goes with the notice.
      if (!document.activeElement || document.activeElement.matches("body, #note *")) button.focus();
    }); });
    if (!added) setState("");
    button.focus();
  };
  return (
    <Show when={text()}>
      <div class="drawing-keep"><Button ref={(el: HTMLButtonElement) => { button = el; }} variant="outline" size="sm" aria-disabled={!!state()} onClick={() => void add()}>{state() === "added" ? "Added" : "Add to note"}</Button></div>
    </Show>
  );
}

export const Stopped = (props: { again: () => void }) => (
  <div class="drawing-stopped"><p>This drawing stopped working.</p><Button variant="outline" size="sm" onClick={() => props.again()}>Try again</Button></div>
);

function Part(props: { store?: Store | undefined; nav?: Pick<Nav, "page"> | undefined; part: DrawingPart; unsaid?: boolean; kept?: boolean }) {
  // A run that goes on sends its parts again. An equal one stays as it is,
  // with the member's answers in it.
  const part = createMemo(() => props.part, undefined, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  return (
    <>
      <p class="drawing-title" dir="auto">{part().title}</p>
      <Show when={!props.unsaid || part().differs}><From store={props.store} nav={props.nav} part={part()} unsaid={props.unsaid} kept={props.kept} /></Show>
      <ErrorBoundary fallback={(_, reset) => <Stopped again={reset} />}>
        <Show when={readPart(part())} keyed fallback={<p class="drawing-text" dir="auto">{part().text}</p>}>{(read) => (
          <>
            <Picture store={props.store} read={read} />
            <Show when={read.part.say}><p class="drawing-say" dir="auto">{read.part.say}</p></Show>
          </>
        )}</Show>
      </ErrorBoundary>
    </>
  );
}

function Picture(props: { store?: Store | undefined; read: Readable }): JSX.Element {
  const { read } = props;
  if (read.kind === "quiz") return <Quiz store={props.store} part={read.part} />;
  if (read.kind === "comparison") return <Comparison part={read.part} />;
  if (read.kind === "simulation") return <Simulation store={props.store} part={read.part} />;
  if (read.kind === "timeline" || read.kind === "steps") return <Entries part={read.part} />;
  return (
    <>
      <div class="sr-only"><For each={pictureLines(read.part)}>{(line) => <p>{line}</p>}</For></div>
      {read.kind === "diagram" ? <Diagram part={read.part} /> : <Graph read={read} />}
    </>
  );
}

// Where a part is from. The labels are the app's and the words after them the
// model's. `kept` in a note, one can name a note that isn't in this workspace,
// or say nothing of where it is from (`unsaid`).
function From(props: { store?: Store | undefined; nav?: Pick<Nav, "page"> | undefined; part: DrawingPart; unsaid?: boolean | undefined; kept?: boolean | undefined }) {
  const store = props.store && useStore(props.store);
  const notes = () => (Array.isArray(props.part.notes) ? props.part.notes : []);
  const titleOf = (id: string) => noteTitle({ title: store?.().pages.get(id)?.title || "" });
  const open = (id: string) => (props.nav ? props.nav.page(id) : void (location.hash = `#/page/${id}`));
  return (
    <div class="drawing-from">
      <Show when={props.part.differs}>
        <p class="related-strip"><span class="related-label">Your notes differ</span><span class="related-site" dir="auto">{props.part.differs}</span></p>
      </Show>
      <Show when={notes().length}>
        <p class="related-strip">
          <span class="related-label">From your notes</span>
          <For each={notes().filter((note) => !props.kept || store?.().pages.has(note.id))}>{(note) => <button type="button" class="link related-link" data-tone="quiet" title={titleOf(note.id)} onClick={() => open(note.id)}>{titleOf(note.id)}</button>}</For>
        </p>
      </Show>
      <Show when={!props.unsaid && (!notes().length || props.part.added)}>
        <p class="related-strip"><span class="related-label">Not from your notes</span><Show when={props.part.added}><span class="related-site" dir="auto">{props.part.added}</span></Show></p>
      </Show>
    </div>
  );
}

// A timeline, or the lines of a worked answer, the last of which is the result.
function Entries(props: { part: EntriesPart }) {
  return (
    <ol class="entries" data-kind={props.part.kind}><For each={props.part.entries}>{(entry, n) => (
      <li><b dir="auto">{entry.label ?? n() + 1}</b><span dir="auto">{entry.text}</span></li>
    )}</For></ol>
  );
}

// One that is wider than its place scrolls sideways, by keys too.
function Comparison(props: { part: ComparisonPart }) {
  const { title, columns, rows } = props.part;
  let box!: HTMLDivElement;
  const [wide, setWide] = createSignal(false);
  onMount(() => {
    const sized = new ResizeObserver(() => setWide(box.scrollWidth > box.clientWidth));
    sized.observe(box);
    onCleanup(() => sized.disconnect());
  });
  return (
    <div class="comparison-scroll" ref={box} {...(wide() ? { tabindex: 0, role: "region", "aria-label": title } : {})}>
      <table class="comparison">
        <thead><tr><td /><For each={columns}>{(name) => <th scope="col" dir="auto">{name}</th>}</For></tr></thead>
        <tbody><For each={rows}>{([name, ...cells]) => <tr><th scope="row" dir="auto">{name}</th><For each={cells}>{(cell) => <td dir="auto">{cell || "–"}</td>}</For></tr>}</For></tbody>
      </table>
    </div>
  );
}

// Boxes in rows that wrap, and the arrows between them in the gaps.
function Diagram(props: { part: DiagramPart }) {
  const { part } = props;
  const rows = rowsOf(part);
  let root!: HTMLDivElement;
  const [lines, setLines] = createSignal<{ d: string; head: string }[]>([]);
  const inside = (n: number, of: number) => {
    for (let up = part.items[n]!.in; up !== undefined; up = part.items[up]!.in) if (up === of) return true;
    return false;
  };
  const measure = () => {
    const origin = root.getBoundingClientRect();
    if (!origin.width) return;
    const boxes = new Map([...root.querySelectorAll<HTMLElement>("[data-at]")].map((el) => {
      const r = el.getBoundingClientRect();
      return [el.dataset.at!, { x: r.x - origin.x, y: r.y - origin.y, w: r.width, h: r.height }];
    }));
    const groups = part.items.flatMap((_, n) => (rows.has(n) ? [n] : []));
    setLines(routed(
      { w: origin.width, h: origin.height },
      [...boxes].flatMap(([at, box]) => (at[0] === "i" && rows.has(Number(at.slice(1))) ? [] : [box])),
      groups.map((n) => boxes.get(`i${n}`)!),
      part.arrows.map(({ from, to }, n) => ({
        from: { box: boxes.get(`i${from}`)!, within: inside(to, from) },
        to: { box: boxes.get(`i${to}`)!, within: inside(from, to) },
        label: boxes.get(`l${n}`),
        open: groups.map((g) => inside(from, g) || inside(to, g))
      }))
    ));
  };
  onMount(() => {
    // Every box, as larger text can move one without a change of the whole.
    const sized = new ResizeObserver(measure);
    for (const el of [root, ...root.querySelectorAll("[data-at]")]) sized.observe(el);
    onCleanup(() => sized.disconnect());
  });
  const Rows = (own: { of: number }): JSX.Element => (
    <For each={rows.get(own.of) ?? []}>{(row) => <div class="diagram-row"><For each={row}>{(cell) => <CellBox cell={cell} />}</For></div>}</For>
  );
  const CellBox = (own: { cell: Cell }): JSX.Element => {
    const { cell } = own;
    if ("label" in cell) return <span class="diagram-label" data-at={`l${cell.label}`} dir="auto">{part.arrows[cell.label]!.label}</span>;
    const n = cell.item, name = part.items[n]!.name || "–";
    return rows.has(n)
      ? <div class="diagram-group" data-at={`i${n}`}><span class="diagram-name" data-at={`t${n}`} dir="auto">{name}</span><Rows of={n} /></div>
      : <span class="diagram-item" data-at={`i${n}`} dir="auto">{name}</span>;
  };
  return (
    <div class="diagram" ref={root} style={{ "--lanes": Math.min(part.arrows.length, 12) }} aria-hidden="true">
      <svg class="diagram-lines"><For each={lines()}>{(line) => <><path d={line.d} /><path d={line.head} /></>}</For></svg>
      <Rows of={-1} />
    </div>
  );
}

// A currency's sign stands before the number: "−$35".
export const withUnit = (value: number, unit: string) => (/^\p{Sc}$/u.test(unit) ? sayNumber(value).replace(/^−?/, `$&${unit === "$" ? "$$" : unit}`) : `${sayNumber(value)}${unit && !/^[%°]/.test(unit) ? " " : ""}${unit}`);

// `at`: where the slider x stands, kept by a sheet, which shows what it reads
// itself (answer_sheet.tsx). `done` runs once the slider is let go.
export function Graph(props: { read: Extract<Readable, { kind: "graph" }>; at?: { value: number; set: (value: number) => void; done: (value: number) => void; disabled: boolean } }) {
  const { part, formulas } = props.read;
  const [own, setVars] = createSignal<Record<string, number>>(Object.fromEntries(part.sliders.map((s) => [s.name, s.value])));
  const vars = () => (props.at ? { x: props.at.value } as Record<string, number> : own());
  const height = heightOf(part, formulas);
  const curves = createMemo(() => curvesAt(part, formulas, vars()));
  const top = (value: number) => 100 - ((value - height.min) / (height.max - height.min)) * 100;
  const left = (value: number) => ((value - part.x.min) / (part.x.max - part.x.min)) * 100;
  // Where a slider named x reads the curves.
  const x = () => vars().x;
  const read = (n: number) => curves()[n]!(x()!);
  const reads = () => (x() === undefined ? "" : part.curves.map((c, n) => `${c.name} ${withUnit(read(n), part.y.unit)}`).join(", "));
  const axis = (of: GraphPart["x"] | GraphPart["y"]) => (of.unit ? `${of.label} (${of.unit})` : of.label);
  return (
    <>
      <div class="graph" aria-hidden="true">
        <p class="graph-up" dir="auto">{axis(part.y)}</p>
        <div class="graph-ticks"><For each={height.ticks}>{(tick) => <span style={{ "--at": `${top(tick)}%` }}>{sayNumber(tick)}</span>}</For></div>
        <div class="graph-plot">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none">
            <For each={height.ticks}>{(tick) => <path class="graph-grid" classList={{ zero: Math.abs(tick) < 1e-12 }} d={`M0 ${top(tick)}H100`} />}</For>
            <For each={part.curves}>{(_, n) => <path class="graph-curve" data-curve={n()} d={pathOf(curves()[n()]!, part, n(), height)} />}</For>
          </svg>
          <Show when={x() !== undefined}>
            <i class="graph-at" style={{ left: `${left(x()!)}%` }} />
            <For each={part.curves}>{(_, n) => (
              <Show when={top(read(n())) >= 0 && top(read(n())) <= 100}><i class="graph-dot" data-curve={n()} style={{ left: `${left(x()!)}%`, top: `${top(read(n()))}%` }} /></Show>
            )}</For>
          </Show>
        </div>
        <div class="graph-across"><span>{sayNumber(part.x.min)}</span><span dir="auto">{axis(part.x)}</span><span>{sayNumber(part.x.max)}</span></div>
      </div>
      <Show when={!props.at && (part.curves.length > 1 || x() !== undefined)}>
        <ul class="graph-key" aria-hidden="true"><For each={part.curves}>{(curve, n) => (
          <li><svg viewBox="0 0 24 8"><path class="graph-curve" data-curve={n()} d="M0 4H24" /></svg><span dir="auto">{curve.name}</span><Show when={x() !== undefined}><b>{withUnit(read(n()), part.y.unit)}</b></Show></li>
        )}</For></ul>
      </Show>
      <For each={part.sliders}>{(slider) => (
        <Slider slider={slider} value={vars()[slider.name]!} reads={slider.name === "x" ? reads() : ""} set={(value) => (props.at ? props.at.set(value) : setVars({ ...vars(), [slider.name]: value }))} done={props.at?.done} disabled={props.at?.disabled} />
      )}</For>
    </>
  );
}

// The number of steps of a slider on e-ink, which can't follow a finger.
const EINK_STEPS = 10;

export function Slider(props: { slider: GraphSlider; value: number; reads: string; set: (value: number) => void; done?: ((value: number) => void) | undefined; disabled?: boolean | undefined }) {
  const id = createUniqueId();
  const { slider } = props;
  const [eink, setEink] = createSignal(einkOn());
  onCleanup(onDisplayChange(() => setEink(einkOn())));
  const says = () => withUnit(props.value, slider.unit);
  const step = (way: 1 | -1) => {
    const size = (slider.max - slider.min) / EINK_STEPS;
    const next = Math.round((props.value - slider.min) / size + way) * size + slider.min;
    const value = Math.min(slider.max, Math.max(slider.min, Number(next.toPrecision(12))));
    props.set(value);
    props.done?.(value);
  };
  return (
    <div class="graph-slider">
      <label for={id} dir="auto">{slider.label}</label>
      <Show when={eink()} fallback={<>
        <output for={id} aria-live="off">{says()}</output>
        <input id={id} type="range" min={slider.min} max={slider.max} step={slider.step} value={props.value} aria-valuetext={[says(), props.reads].filter(Boolean).join(", ")} disabled={props.disabled} onInput={(e) => props.set(e.currentTarget.valueAsNumber)} onChange={(e) => props.done?.(e.currentTarget.valueAsNumber)} />
      </>}>
        <div class="graph-steps" role="group" aria-label={slider.label}>
          <IconButton label={`Less, ${slider.label}`} disabled={props.disabled || props.value <= slider.min} onClick={() => step(-1)}><Minus size={16} /></IconButton>
          <output id={id}>{says()}<span class="sr-only">{props.reads && `, ${props.reads}`}</span></output>
          <IconButton label={`More, ${slider.label}`} disabled={props.disabled || props.value >= slider.max} onClick={() => step(1)}><Plus size={16} /></IconButton>
        </div>
      </Show>
    </div>
  );
}

// Letters, digits and signs of an answer, whatever its case, accents, spaces,
// hyphens between letters, quotes and article.
const plain = (text: string) => text.replaceAll("−", "-").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/["'“”‘’`´]/g, "").trim()
  .replace(/[\s.,;:!?]+$/, "").replace(/^(the|an?)\s+(?=\S)/, "").replace(/(\p{L})[-‐‑\s]+(?=\p{L})/gu, "$1").replace(/\s+/g, " ") || text.trim();
// What a number can mean: a comma stands before thousands or decimals.
const numbers = (text: string) => [
  .../^[+-]?(\d+([.,]\d+)?|[.,]\d+)$/.test(text) && !/^[+-]?[1-9]\d{0,2},\d\d0$/.test(text) ? [Number(text.replace(",", "."))] : [],
  .../^[+-]?[1-9]\d{0,2}([, ]\d{3})+(\.\d+)?$/.test(text) ? [Number(text.replace(/[, ]/g, ""))] : []
];
const rightAnswer = (q: QuizQuestion) => (q.answers ? q.answers[q.right]! : q.right[0]!);
function isRight(q: QuizQuestion, given: string | number) {
  if (typeof given === "number") return given === q.right;
  const said = plain(given), values = numbers(said);
  return !q.answers && q.right.some((form) => plain(form) === said || numbers(plain(form)).some((value) => values.includes(value)));
}

const CARDS = "flashcards", COLLECTION = "cards";

function Quiz(props: { store?: Store | undefined; part: QuizPart }) {
  const id = createUniqueId();
  const store = props.store && useStore(props.store);
  const { questions, title } = props.part;
  const [at, setAt] = createSignal(0);
  // The place of the answer that was pressed, or the words typed.
  const [given, setGiven] = createSignal<string | number | null>(null);
  const [typed, setTyped] = createSignal("");
  const [wrong, setWrong] = createSignal<QuizQuestion[]>([]);
  const [added, setAdded] = createSignal<"" | "adding" | "added">("");
  let head: HTMLElement | undefined, next: HTMLButtonElement | undefined;
  const question = () => questions[at()];
  const right = () => given() !== null && isRight(question()!, given()!);

  const answer = (value: string | number) => {
    if (given() !== null || value === "") return;
    setGiven(value);
    if (!isRight(question()!, value)) setWrong([...wrong(), question()!]);
    next?.focus({ preventScroll: true });
    next?.scrollIntoView?.({ block: "nearest" });
  };
  const go = (to: number) => {
    if (!to) { setWrong([]); setAdded(""); }
    setGiven(null);
    setTyped("");
    setAt(to);
  };
  createEffect(on(at, () => { head?.focus({ preventScroll: true }); head?.scrollIntoView?.({ block: "nearest" }); }, { defer: true }));

  const cards = () => { const host = store && hostFor(store()); return host?.running.has(CARDS) ? host : null; };
  // Cards as Study's own tool makes them: with no schedule they are due at once.
  const add = () => attempt(async () => {
    const host = cards();
    if (!host || added()) return;
    const asked = wrong();
    let made: string[] = [];
    const make = async () => {
      const known = await host.collectionRecords(CARDS, COLLECTION, { filter: { deck: title } });
      for (const q of asked) {
        if (known.some((r) => r.data?.front === q.question)) continue;
        const card = await host.createRecord(CARDS, COLLECTION, { front: q.question, back: `${rightAnswer(q)}\n\n${q.why}`, deck: title });
        if (card) made.push(card);
      }
      setAdded("added");
    };
    const undo = async () => {
      const gone = made;
      made = [];
      for (const card of gone) await host.deleteRecord(CARDS, COLLECTION, card);
      setAdded("");
    };
    setAdded("adding");
    try { await make(); } catch (e) { await undo().catch(() => setAdded("")); throw e; }
    if (!made.length) return void notice({ text: "Already in Cards" });
    notice({ text: made.length === 1 ? "1 card added" : `${made.length} cards added`, undo: { run: undo, redo: make } });
  });

  return (
    <div class="quiz">
      <Show when={question()} fallback={<>
        <p class="quiz-result" tabIndex={-1} ref={(el) => (head = el)}>{questions.length - wrong().length} of {questions.length} right</p>
        <Show when={wrong().length}><ul class="quiz-wrong"><For each={wrong()}>{(q) => <li><p dir="auto">{q.question}</p><p class="quiz-right"><Check size={16} aria-hidden="true" /><span class="sr-only">Right answer</span><span dir="auto">{rightAnswer(q)}</span></p></li>}</For></ul></Show>
        <div class="quiz-end">
          <Show when={wrong().length && cards()}><Button size="sm" disabled={!!added()} onClick={() => void add()}>{added() === "added" ? "Added to Cards" : "Add wrong answers to Cards"}</Button></Show>
          <Button variant="outline" size="sm" onClick={() => go(0)}>Try again</Button>
        </div>
      </>}>{(q) => (
        <>
          <p class="quiz-count">{at() + 1} of {questions.length}</p>
          <p class="quiz-question" id={id} tabIndex={-1} ref={(el) => (head = el)} dir="auto">{q().question}</p>
          <Show when={q().answers} fallback={
            <form class="quiz-typed" onSubmit={(e) => { e.preventDefault(); answer(typed().trim()); }}>
              <TextField value={typed()} onChange={setTyped} disabled={given() !== null}>
                <TextFieldLabel class="sr-only">Your answer</TextFieldLabel>
                <TextFieldInput type="text" autocomplete="off" aria-describedby={id} />
              </TextField>
              <Button type="submit" variant="outline" disabled={given() !== null || !typed().trim()}>Check</Button>
            </form>
          }>{(answers) => (
            <div class="quiz-answers" role="group" aria-labelledby={id}>
              <For each={answers()}>{(text, n) => {
                const mark = () => (given() === null ? "" : n() === q().right ? "right" : n() === given() ? "wrong" : "");
                return (
                  <Button variant="outline" class="quiz-answer" data-mark={mark() || undefined} disabled={given() !== null} onClick={() => answer(n())}>
                    <span dir="auto">{text}</span>
                    <Show when={mark()}>{(m) => <>{m() === "right" ? <Check size={16} aria-hidden="true" /> : <X size={16} aria-hidden="true" />}<span class="sr-only">{m() === "right" ? "Right answer" : "Your answer"}</span></>}</Show>
                  </Button>
                );
              }}</For>
            </div>
          )}</Show>
          <div role="status"><Show when={given() !== null}>
            <p class="quiz-why"><b data-mark={right() ? "right" : "wrong"}>{right() ? <Check size={16} aria-hidden="true" /> : <X size={16} aria-hidden="true" />}{right() ? "Right" : "Wrong"}</b> <Show when={!right() && !q().answers}><span dir="auto">{rightAnswer(q())}</span></Show> <span dir="auto">{q().why}</span></p>
          </Show></div>
          <Show when={given() !== null}><Button ref={(el: HTMLButtonElement) => { next = el; }} variant="outline" size="sm" onClick={() => go(at() + 1)}>{at() + 1 < questions.length ? "Next" : "See result"}</Button></Show>
        </>
      )}</Show>
    </div>
  );
}
