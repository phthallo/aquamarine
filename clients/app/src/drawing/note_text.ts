import type { ComparisonPart, DiagramPart, DrawingPart, EntriesPart, GraphPart, GraphSlider, QuizPart, SimulationPart } from "../types";
import { readPart } from "./read";

// A drawing as the lines between the fences of a note's ```drawing block.
// They are read by any app that shows the note, so they are words, one thing
// a line:
//
//   timeline: How the cell theory grew
//   say: Four steps in 190 years
//   - 1665 | Hooke names cells
//   from your notes: <id>, <id>
//
// The core finds the first line, the last and those of code (markdown/drawing.rs).
const LIMIT = 48_000;
const NOTES = 5;
const NOTE_ID = /^[\w-]{1,64}$/;
const NUMBER = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i;

// What parts a line, written with a \ before it where it is a word's own.
const own = (text: string) => text.replace(/[\\|→]/g, "\\$&");
const line = (text: string) => text.replace(/\s+/g, " ").trim();

// `text` parted at each `sign` that has no \ before it.
function split(text: string, sign: string): string[] {
  const parts = [""];
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "\\" && i + 1 < text.length) parts[parts.length - 1] += c + text[++i];
    else if (c === sign) parts.push("");
    else parts[parts.length - 1] += c;
  }
  return parts;
}
const plain = (text: string) => text.replace(/\\([\\|→])/g, "$1").trim();
const cells = (text: string) => split(text, "|").map(plain);

const row = (...texts: (string | number)[]) => texts.map((t) => own(line(String(t)))).join(" | ");
const span = (of: { min?: number; max?: number }) => (of.min === undefined || of.max === undefined ? [] : [`${of.min} to ${of.max}`]);

const sliderLine = (s: GraphSlider) => `slider: ${row(s.name, s.label, s.unit, ...span(s), `step ${s.step}`, `at ${s.value}`)}`;

function linesOf(part: DrawingPart): string[] {
  if (part.kind === "timeline") return (part as EntriesPart).entries.map((e) => `- ${row(e.label!, e.text)}`);
  if (part.kind === "steps") return (part as EntriesPart).entries.map((e, n) => `${n + 1}. ${line(e.text)}`);
  if (part.kind === "comparison") {
    const { columns, rows } = part as ComparisonPart;
    return [["", ...columns], ...rows].map((r) => `| ${row(...r)} |`);
  }
  if (part.kind === "diagram") {
    const { items, arrows } = part as DiagramPart;
    const under = (up: number | undefined, indent: string): string[] => items.flatMap((item, n) => (item.in === up ? [`${indent}- ${row(item.name)}`, ...under(n, `${indent}  `)] : []));
    return [...under(undefined, ""), ...arrows.map((a) => `${row(items[a.from]!.name)} → ${a.label ? row(items[a.to]!.name, a.label) : row(items[a.to]!.name)}`)];
  }
  if (part.kind === "graph") {
    const { x, y, curves, sliders } = part as GraphPart;
    return [
      `across: ${row(x.label, x.unit, ...span(x))}`,
      `up: ${row(y.label, y.unit, ...span(y))}`,
      ...curves.map((c) => (c.formula !== undefined ? `curve: ${row(c.name, c.formula)}` : `points: ${row(c.name, c.points!.map((p) => p.join(", ")).join("; "))}`)),
      ...sliders.map(sliderLine)
    ];
  }
  if (part.kind === "simulation") {
    const { x, y, sliders, switches, readings, code } = part as SimulationPart;
    return [
      `across: ${span(x)}`,
      `up: ${span(y)}`,
      ...sliders.map(sliderLine),
      ...switches.map((s) => `switch: ${row(s.name, s.label, s.on ? "on" : "off")}`),
      ...readings.map((r) => `reading: ${row(r.label, r.unit)}`),
      ...code.split("\n").map((l) => `code: ${l}`.trimEnd())
    ];
  }
  return (part as QuizPart).questions.flatMap((q) => [
    `question: ${line(q.question)}`,
    ...(q.answers ? q.answers.map((a, n) => `${n === q.right ? "right" : "answer"}: ${row(a)}`) : [`right: ${row(...q.right)}`]),
    `why: ${line(q.why)}`
  ]);
}

// The lines that keep `part` in a note, or null for one that this app can't
// draw or that wouldn't be read back as it is.
export function writeNoteText(part: DrawingPart): string | null {
  const read = readPart(part);
  if (!read) return null;
  const said = (key: string, text: string | undefined) => (text ? [`${key}: ${line(text)}`] : []);
  const text = [
    `${part.kind}: ${line(part.title)}`,
    ...said("say", part.say),
    ...linesOf(read.part),
    ...said("your notes differ", part.differs),
    ...(part.added || !part.notes.length ? [`not from your notes: ${line(part.added ?? "")}`.trim()] : []),
    ...said("from your notes", part.notes.map((n) => n.id).join(", "))
  ].join("\n");
  return readNoteText(text) && text;
}

const number = (text: string | undefined) => {
  if (!text || !NUMBER.test(text)) throw new SyntaxError("number");
  return Number(text);
};
function ends(text: string | undefined) {
  const m = /^(\S+) to (\S+)$/.exec(text ?? "");
  return { min: number(m?.[1]), max: number(m?.[2]) };
}
const after = (word: string, text: string | undefined) => {
  if (!text?.startsWith(`${word} `)) throw new SyntaxError(word);
  return number(text.slice(word.length + 1));
};
function exactly(list: string[], ...counts: number[]) {
  if (!counts.includes(list.length)) throw new SyntaxError("cells");
  return list;
}

function slider([name, label, unit, from, step, value]: string[]) {
  return { name, label, unit, ...ends(from), step: after("step", step), value: after("at", value) };
}

// What a line of `kind` adds to it, by its place after the title.
const READERS: Record<string, (lines: string[]) => object> = {
  timeline: (lines) => ({ entries: lines.map((l) => {
    const [label, text] = exactly(cells(must(/^- (.*)$/, l)[1]!), 2);
    return { label, text };
  }) }),
  steps: (lines) => ({ entries: lines.map((l) => ({ text: must(/^\d{1,3}\. (.*)$/, l)[1]!.trim() })) }),
  comparison: (lines) => {
    const [head, ...rows] = lines.map((l) => cells(must(/^\|(.*[^\\]|)\|$/, l)[1]!));
    if (head?.[0]) throw new SyntaxError("head");
    return { columns: head?.slice(1), rows };
  },
  diagram: (lines) => {
    const items: DiagramPart["items"] = [], arrows: DiagramPart["arrows"] = [];
    // The last item at each depth.
    const open: number[] = [];
    for (const l of lines) {
      const sides = split(l, "→");
      if (sides.length === 1) {
        const [, indent, name] = must(/^((?: {2})*)- (.*)$/, l);
        const depth = indent!.length / 2;
        if (depth > open.length || arrows.length) throw new SyntaxError("item");
        open.length = depth;
        const up = open.at(-1);
        items.push({ name: exactly(cells(name!), 1)[0]!, ...(up === undefined ? {} : { in: up }) });
        open.push(items.length - 1);
        continue;
      }
      const [to, label = ""] = exactly(cells(exactly(sides, 2)[1]!), 1, 2);
      const place = (name: string) => {
        const at = items.flatMap((item, n) => (item.name.toLowerCase() === name.toLowerCase() ? [n] : []));
        if (at.length !== 1) throw new SyntaxError("arrow");
        return at[0]!;
      };
      arrows.push({ from: place(plain(sides[0]!)), to: place(to!), label });
    }
    return { items, arrows };
  },
  graph: (lines) => {
    const axes: Record<string, object> = {}, curves: object[] = [], sliders: object[] = [];
    for (const l of lines) {
      const [, key, rest] = must(/^(across|up|curve|points|slider): (.*)$/, l);
      const [name, ...more] = cells(rest!);
      if (key === "across" || key === "up") {
        const axis = key === "across" ? "x" : "y";
        if (axes[axis]) throw new SyntaxError(axis);
        exactly(more, 1, 2);
        axes[axis] = { label: name, unit: more[0], ...(more[1] === undefined ? {} : ends(more[1])) };
      } else if (key === "slider") {
        sliders.push(slider([name!, ...exactly(more, 5)]));
      } else {
        const [text] = exactly(more, 1);
        curves.push(key === "curve" ? { name, formula: text } : { name, points: text!.split(";").map((p) => exactly(p.split(","), 2).map((n) => number(n.trim()))) });
      }
    }
    return { ...axes, curves, sliders };
  },
  simulation: (lines) => {
    const frame: Record<string, object> = {}, sliders: object[] = [], switches: object[] = [], readings: object[] = [], code: string[] = [];
    for (const l of lines) {
      const [, key, rest = ""] = must(/^(across|up|slider|switch|reading|code):(?: (.*))?$/, l);
      if (key === "code") { code.push(rest); continue; }
      const given = cells(rest);
      if (key === "across" || key === "up") {
        if (frame[key]) throw new SyntaxError(key);
        frame[key] = ends(exactly(given, 1)[0]);
      } else if (key === "slider") sliders.push(slider(exactly(given, 6)));
      else if (key === "switch") {
        const [name, label, on] = exactly(given, 3);
        if (on !== "on" && on !== "off") throw new SyntaxError("switch");
        switches.push({ name, label, on: on === "on" });
      } else {
        const [label, unit] = exactly(given, 2);
        readings.push({ label, unit });
      }
    }
    return { x: frame.across, y: frame.up, sliders, switches, readings, code: code.join("\n") };
  },
  quiz: (lines) => {
    const questions: { question: string; answers: string[]; right: string[] | null; at: number; why: string | null }[] = [];
    for (const l of lines) {
      const [, key, text] = must(/^(question|answer|right|why): (.*)$/, l);
      const q = questions.at(-1);
      if (key === "question") {
        if (q && q.why === null) throw new SyntaxError("why");
        questions.push({ question: text!.trim(), answers: [], right: null, at: 0, why: null });
        continue;
      }
      if (!q || q.why !== null) throw new SyntaxError("question");
      if (key === "answer") q.answers.push(exactly(cells(text!), 1)[0]!);
      else if (key === "why" && q.right) q.why = text!.trim();
      else if (key === "right" && !q.right) { q.right = cells(text!); q.at = q.answers.length; }
      else throw new SyntaxError(key);
    }
    return { questions: questions.map(({ question, answers, right, at, why }) => {
      if (why === null) throw new SyntaxError("why");
      return answers.length
        ? { question, answers: [...answers.slice(0, at), exactly(right!, 1)[0]!, ...answers.slice(at)], right: at, why }
        : { question, right: right!, why };
    }) };
  }
};

function must(shape: RegExp, text: string) {
  const m = shape.exec(text);
  if (!m) throw new SyntaxError("line");
  return m;
}

// The drawing that `text` keeps, or null when any of it isn't as above: then
// its words are shown. `sourced`: it says where it is from. A drawing that a
// person typed may not.
export function readNoteText(text: string): { part: DrawingPart; sourced: boolean } | null {
  if (text.length > LIMIT) return null;
  const [first = "", ...rest] = text.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
  try {
    const [, kind, title] = must(/^([a-z]+): (.+)$/, first);
    if (!Object.hasOwn(READERS, kind!)) return null;
    const about: Record<string, string> = {}, lines: string[] = [];
    for (const l of rest) {
      const m = /^(say|your notes differ|not from your notes|from your notes):(?: (.*))?$/.exec(l);
      if (!m) { lines.push(l); continue; }
      if (m[1]! in about) return null;
      about[m[1]!] = m[2]?.trim() ?? "";
    }
    const { say, "your notes differ": differs, "not from your notes": added, "from your notes": from } = about;
    const notes = from ? from.split(",").map((id) => ({ id: id.trim() })) : [];
    if (notes.length > NOTES || !notes.every((n) => NOTE_ID.test(n.id))) return null;
    const part: DrawingPart = { kind: kind!, title: title!.trim(), notes, text, ...READERS[kind!]!(lines), ...(say && { say }), ...(added && { added }), ...(differs && { differs }) };
    return readPart(part) && { part, sourced: notes.length > 0 || added !== undefined };
  } catch (e) {
    if (e instanceof SyntaxError) return null;
    throw e;
  }
}
