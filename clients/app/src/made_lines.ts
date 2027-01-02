import type { DateOrder } from "./date_phrases";
import { ERRAND } from "./plan_words";
import { namesDiffer } from "./suggest_subject";
import { daysNamed, maskText, typedText, type Block } from "./suggestions";
import type { JournalCapture } from "./types";

// Which lines of a note already have their task or event, told by what was
// made and not by how many.

// A task or event that may come from a line of the open note. `day` and
// `time` are on the workspace's clock. `entry` is the time in the stamp of
// the journal entry it was made from, null when none was saved.
// `linked`: it links to this note. An event that Capture's AI made before
// events had their entry doesn't, nor does the task of an entry that was moved
// here from another note.
export interface MadeRecord { type: "task" | "event"; id: string; title: string; day: string | null; time: string | null; entry: string | null; open: boolean; linked: boolean }

export const sameRecords = (a: MadeRecord[], b: MadeRecord[]) => a.length === b.length
  && a.every((x, i) => (Object.keys(x) as (keyof MadeRecord)[]).every((k) => x[k] === b[i][k]));

// What a suggestion would make: its title and the words it covers.
export interface Plan { texts: string[]; day: string | null; time: string | null }

// A line that Capture makes a task from without the AI, ticked off or not.
const CHECKBOX = /^\s*(?:-\s*)?\[[ xX]?\]\s+\S/;
const TICKED = /^\s*(?:-\s*)?\[[xX]\]/;
const BOX = /^\s*(?:(?:[-*+]|\d+[.)])\s*)?\[[ xX]?\]\s+/;
const UNSPACED = /[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Thai}]/u;
// Words that two lines about different things share.
const FILL = new Set("the an and or for with about this that from into our their my your her his its to of on in at by is are be it we he she they me us him them need needs have has gotta must should please pls dont don forget remember todo due re some".split(" "));

interface Words { plain: string; said: Set<string>; errands: string[] }

function wordsOf(text: string): Words {
  const all = text.replace(BOX, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const said = all.filter((w) => !FILL.has(w) && (w.length > 1 || UNSPACED.test(w)));
  return { plain: all.join(" "), said: new Set(said.filter((w) => !ERRAND.has(w))), errands: said.filter((w) => ERRAND.has(w)) };
}

// Whether `a` and `b` say the same thing to do. At the `same` day and time one
// word in common is enough.
function alike(a: Words, b: Words, same: boolean) {
  if (!a.plain || !b.plain) return false;
  if (a.plain === b.plain || (UNSPACED.test(a.plain) && (b.plain.includes(a.plain) || a.plain.includes(b.plain)))) return true;
  let both = 0;
  for (const w of a.said) if (b.said.has(w)) both++;
  if (!both || namesDiffer(a.plain, b.plain)) return false;
  if (same) return true;
  // "email sam" is not "call sam".
  if (a.errands.length && b.errands.length && !a.errands.some((w) => b.errands.includes(w))) return false;
  return both === a.said.size || both === b.said.size || both * 2 > Math.max(a.said.size, b.said.size);
}

const add = <K, V>(map: Map<K, V[]>, key: K, value: V) => { const list = map.get(key); if (list) list.push(value); else map.set(key, [value]); };

interface Read { words: Words; days: { day: string | null; time: string | null }[] }
// The same lines and titles are read on every key.
const reads = new Map<string, Read>();
let readFor = "";

// Reads the lines of `blocks` against `made`. `captures`: what Capture did with
// the note's entries, null while that can't be told. `today` is the day the
// note is about.
export function madeLines(blocks: Block[], made: MadeRecord[], captures: JournalCapture[] | null, today: string, order: DateOrder) {
  const key = `${today} ${order}`;
  if (readFor !== key || reads.size >= 5000) { reads.clear(); readFor = key; }
  // `text` without the days and times in it, and those.
  const read = (text: string): Read => {
    let out = reads.get(text);
    if (!out) {
      const days = daysNamed(maskText(text), today, order);
      let bare = text;
      for (const d of [...days].reverse()) bare = `${bare.slice(0, d.from)} ${bare.slice(d.to)}`;
      reads.set(text, out = { words: wordsOf(bare), days: days.map((d) => ({ day: d.date ?? (d.time ? today : null), time: d.time })) });
    }
    return out;
  };

  // The entry that each block is in or, in Edit, is a list below. A blank line
  // doesn't end the entry here, because Capture read past it. Two entries may
  // have one stamp.
  const entries = new Map<Block, string>();
  const inEntry = new Map<string, Block[]>();
  const stamps = new Map<string, number>();
  if (made.length || captures?.length) {
    let entry: string | null = null;
    for (const b of blocks) {
      entry = b.entry ?? (b.heading != null && b.heading <= 2 ? null : entry);
      if (b.stamped) stamps.set(b.entry!, (stamps.get(b.entry!) ?? 0) + 1);
      if (!entry) continue;
      entries.set(b, entry);
      add(inEntry, entry, b);
    }
  }
  // What was made from each entry, and from each that was moved here, the
  // events of each day that don't link to the note, and the rest.
  const ofEntry = new Map<string, MadeRecord[]>();
  const moved = new Map<string, MadeRecord[]>();
  const onDay = new Map<string, MadeRecord[]>();
  const rest: MadeRecord[] = [];
  for (const m of made) {
    if (m.entry) add(m.linked ? ofEntry : moved, m.entry, m);
    else if (m.linked) rest.push(m);
    else if (m.day) add(onDay, m.day, m);
  }

  const standsFor = (m: MadeRecord, words: Words[], day: string | null, time: string | null) => {
    if ((m.day && day && m.day !== day) || (m.time && time && m.time !== time)) return false;
    const same = m.type === "event" && !!m.day && m.day === day && !!m.time && m.time === time;
    return words.some((w) => alike(read(m.title).words, w, same));
  };

  // The task or event that already stands for `plan`, in `block`. A line
  // outside the journal is not a record of its day: what is finished may be
  // wanted again.
  const record = (block: Block, plan: Plan): MadeRecord | null => {
    if (!made.length) return null;
    const entry = entries.get(block);
    const near = entry ? [...(ofEntry.get(entry) ?? []), ...(moved.get(entry) ?? []), ...rest, ...((plan.day && onDay.get(plan.day)) || [])] : rest.filter((m) => m.open);
    const words = near.length ? plan.texts.filter((t) => t.trim()).map((t) => read(t).words) : [];
    return near.find((m) => standsFor(m, words, plan.day, plan.time)) ?? null;
  };

  // For each entry, its lines, how many of its tasks stand for none of them,
  // as they were renamed or moved to another day, and how many of its checkbox
  // lines have no task.
  interface Lines { at: Map<Block, { box: boolean; before: number }[]>; tasks: number; strays: number; boxes: number }
  const entryLines = new Map<string, Lines>();
  const linesOf = (entry: string) => {
    let out = entryLines.get(entry);
    if (out) return out;
    const tasks = (ofEntry.get(entry) ?? []).filter((m) => m.type === "task");
    const stands = (m: MadeRecord, l: Read) => (l.days.length ? l.days : [{ day: null, time: null }]).some((d) => standsFor(m, [l.words], d.day, d.time));
    const lines: (Read & { box: boolean })[] = [];
    const at: Lines["at"] = new Map();
    let before = 0;
    for (const b of inEntry.get(entry)!) {
      at.set(b, typedText(b).split("\n").map((l) => {
        const line = { box: !!b.box || !!b.ticked || CHECKBOX.test(l), before };
        // Capture may have made a task of one ticked off since.
        if (line.box && !b.ticked && !TICKED.test(l)) before++;
        if (l.trim()) lines.push({ box: line.box, ...read(l) });
        return line;
      }));
    }
    out = { at, tasks: tasks.length, strays: tasks.filter((m) => !lines.some((l) => stands(m, l))).length, boxes: lines.filter((l) => l.box && !tasks.some((m) => stands(m, l))).length };
    entryLines.set(entry, out);
    return out;
  };

  // Whether the line of `block` at `at` is done with: `plan` has its record,
  // the AI read its entry, or that isn't known of an entry with a record. With
  // no AI, Capture made a task from each checkbox line, which may be deleted
  // since, and one that fits no line of its entry was changed since.
  const wasRead = (block: Block, at: number, plan: () => Plan) => {
    const { entry } = block;
    if (entry && !captures) return true;
    const from = entry ?? entries.get(block);
    const capture = from && captures?.find((c) => c.anchor === from);
    if (entry && (capture ? capture.ai_read : (stamps.get(entry) ?? 0) < 2 && ofEntry.has(entry))) return true;
    if (capture) {
      const lines = linesOf(from);
      const { box, before } = lines.at.get(block)![typedText(block).slice(0, Math.max(0, at - block.from)).split("\n").length - 1];
      // A list typed below the entry comes after the lines that were captured.
      // A line typed between those can't be told from one whose task is gone.
      if (box ? before < capture.tasks || (entry && lines.tasks < capture.tasks) : entry && lines.strays > lines.boxes) return true;
    }
    return !!record(block, plan());
  };

  return { record, wasRead };
}
