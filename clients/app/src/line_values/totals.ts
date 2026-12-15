import { noteStructure, plainLine, type Block } from "../suggestions";
import { formatMoney, formatNumber, type LineValue, type NumberLocale } from "./calc";

// Totals of the values in a note: per section, under the heading or the
// line ending in ":" that the lines sit under, and for the whole note. The
// device adds them up; values that share a unit are added, others are
// listed side by side.

// A line's value that counts: a calculation's answer, an amount, or (4c)
// an AI value once confirmed.
export interface Counted { block: number; value: LineValue }

export interface Total { unit: string | null; number: number; text: string }

// A section's totals and the lines they add up.
export interface SectionTotal { header: number; totals: Total[]; lines: Counted[] }

export interface NoteTotals { sections: SectionTotal[]; note: Total[] | null }

// A section needs this many values for a total to say more than its line.
const MIN_LINES = 2;

function isHeader(block: Block) {
  return block.heading != null || /:\s*$/.test(plainLine(block.text));
}

export function totalText(unit: string | null, n: number, kind: LineValue["kind"] | null, locale: NumberLocale) {
  if (kind === "currency" && unit) return formatMoney(n, unit, locale);
  return unit ? `${formatNumber(n, locale, 2)} ${unit}` : formatNumber(n, locale, 2);
}

// Adds up values by unit, in the order units first appear.
export function addUp(lines: Counted[], locale: NumberLocale): Total[] {
  const sums = new Map<string, { unit: string | null; number: number; kind: LineValue["kind"] }>();
  for (const { value } of lines) {
    if (value.kind === "date") continue;
    const key = `${value.kind === "currency" ? "$" : ""}${value.unit ?? ""}`;
    const sum = sums.get(key);
    if (sum) sum.number += value.number;
    else sums.set(key, { unit: value.unit, number: value.number, kind: value.kind });
  }
  return [...sums.values()].map((s) => ({ unit: s.unit, number: s.number, text: totalText(s.unit, s.number, s.kind, locale) }));
}

// Each value counts in the section of the nearest heading or line ending
// in ":" above it; a blank line ends a ":" line's section, and a nested
// bullet ending in ":" starts its own. The note's totals show only when
// they say something no single section's total does.
function sectionFinder(blocks: Block[]) {
  const places = noteStructure(blocks);
  // A ":" line's section ends at a blank line, even where its list goes on.
  const blankBetween = (from: number, to: number) => blocks.slice(from + 1, to).some((b) => !plainLine(b.text));
  return (i: number) => [...places[i].chain].reverse().find((j) => isHeader(blocks[j]) && (blocks[j].heading != null || !blankBetween(j, i))) ?? -1;
}

export function noteTotals(blocks: Block[], counted: Counted[], locale: NumberLocale): NoteTotals {
  const sectionOf = sectionFinder(blocks);
  const bySection = new Map<number, Counted[]>();
  // Where the values with a unit are: their section, or -1 outside any.
  const measured = new Map<number, Counted[]>();
  for (const c of counted) {
    if (c.value.kind === "date") continue;
    const header = sectionOf(c.block);
    if (header >= 0) bySection.set(header, [...(bySection.get(header) ?? []), c]);
    // Plain numbers from sums in different places are not one quantity, so
    // only values with a unit go into the note's totals.
    if (c.value.unit) measured.set(header, [...(measured.get(header) ?? []), c]);
  }
  const sections = [...bySection.entries()]
    .filter(([, lines]) => lines.length >= MIN_LINES)
    .map(([header, lines]) => ({ header, lines, totals: addUp(lines, locale) }));
  const all = [...measured.values()].flat();
  return { sections, note: all.length >= MIN_LINES && measured.size > 1 ? addUp(all, locale) : null };
}

// How many checkbox items each section has ticked, for sections with two
// items or more, in the order of their header lines.
export interface ChecklistCount { header: number; ticked: number; items: number }

export function checklistCounts(blocks: Block[]): ChecklistCount[] {
  const sectionOf = sectionFinder(blocks);
  const bySection = new Map<number, ChecklistCount>();
  blocks.forEach((b, i) => {
    if (!b.box && !b.ticked) return;
    const header = sectionOf(i);
    if (header < 0) return;
    const count = bySection.get(header) ?? { header, ticked: 0, items: 0 };
    count.items++;
    if (b.ticked) count.ticked++;
    bySection.set(header, count);
  });
  return [...bySection.values()].filter((c) => c.items >= MIN_LINES).sort((a, b) => a.header - b.header);
}
